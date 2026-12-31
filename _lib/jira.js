// Jira Cloud. The sync is read-only; createTask() below is the one write. Sync pulls issues with the REST API and stores them as records of kind "jira"
// (id "jira_<KEY>"). The UI computes project progress and team performance from these rows.
//
// Env: JIRA_BASE_URL (https://yourteam.atlassian.net), JIRA_EMAIL, JIRA_API_TOKEN (id.atlassian.com -> Security -> API tokens),
//      JIRA_JQL (optional, default: project = $JIRA_PROJECT ... ), JIRA_PROJECT (key, used by the default JQL),
//      JIRA_STORY_POINTS_FIELD (optional, default customfield_10016).
import { q, getSetting, setSetting } from './db.js';

let override = null;
export function setJira(fn) { override = fn; } // tests / local preview: async () => rawIssues[]

// Forgiving config: JIRA_BASE_URL may be any Jira page URL (e.g. a board link) - only the site origin is used;
// the project key is taken from JIRA_PROJECT or, if empty, from a ".../projects/KEY/..." base URL.
const rawBase = () => String(process.env.JIRA_BASE_URL || '').trim().replace(/^(?!https?:\/\/)/i, 'https://');
const base = () => { const r = rawBase(); if (r === 'https://') return ''; try { return new URL(r).origin; } catch { return r.replace(/\/+$/, ''); } };
const projectRef = () => {
  const p = String(process.env.JIRA_PROJECT || '').trim();
  return p || (rawBase().match(/\/projects\/([A-Za-z][A-Za-z0-9_]*)/) || [])[1] || '';
};
export const jiraConfigured = () =>
  !!(override || (base() && process.env.JIRA_EMAIL && process.env.JIRA_API_TOKEN && (process.env.JIRA_JQL || projectRef())));
const pointsField = () => process.env.JIRA_STORY_POINTS_FIELD || 'customfield_10016';
export const jql = () => {
  if (process.env.JIRA_JQL) return process.env.JIRA_JQL;
  const p = projectRef();   // a project KEY (DEV) or a project NAME ("Historica tech"); both work in JQL when quoted
  return `project = "${p.replace(/"/g, '')}" ORDER BY updated DESC`;
};

async function fetchRaw() {
  if (override) return override();
  const auth = 'Basic ' + Buffer.from(`${process.env.JIRA_EMAIL}:${process.env.JIRA_API_TOKEN}`).toString('base64');
  const fields = ['summary', 'status', 'assignee', 'issuetype', 'priority', 'labels', 'created', 'updated', 'resolutiondate', 'duedate', 'parent', pointsField()];
  const out = [];
  let token = null;
  for (let page = 0; page < 40; page++) { // up to 40 x 100 issues
    const body = { jql: jql(), maxResults: 100, fields };
    if (token) body.nextPageToken = token;
    const r = await fetch(`${base()}/rest/api/3/search/jql`, {
      method: 'POST', headers: { authorization: auth, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const why = { 401: 'email or API token is wrong or was revoked', 403: 'this account has no permission for the project', 404: 'site URL or project not found (JIRA_BASE_URL must be the site, e.g. https://yourteam.atlassian.net)', 410: 'Jira endpoint removed - the app needs updating' }[r.status] || '';
      throw new Error(`Jira ${r.status}${why ? ' (' + why + ')' : ''}: ${(j.errorMessages || []).join('; ') || (j.errors && Object.values(j.errors).join('; ')) || j.message || r.statusText}`);
    }
    out.push(...(j.issues || []));
    if (j.isLast || !j.nextPageToken) break;
    token = j.nextPageToken;
  }
  return out;
}

export function toRecord(i) {
  const f = i.fields || {};
  const day = (v) => (v ? String(v).slice(0, 10) : '');
  return {
    key: i.key, summary: f.summary || '', status: f.status?.name || '', cat: f.status?.statusCategory?.key || 'new',
    type: f.issuetype?.name || '', assignee: f.assignee?.displayName || 'Unassigned', priority: f.priority?.name || '',
    labels: f.labels || [], created: day(f.created), updated: day(f.updated), resolved: day(f.resolutiondate), due: day(f.duedate),
    epic: f.parent?.key || '', epicName: f.parent?.fields?.summary || '',
    points: Number(f[pointsField()]) || 0,
    url: base() ? `${base()}/browse/${i.key}` : '',
  };
}

/** Full re-sync: upsert every issue returned by the JQL, delete rows no longer returned. */
export async function syncJira(trigger = 'manual') {
  if (!jiraConfigured()) throw new Error('Jira is not configured (set JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN and JIRA_PROJECT or JIRA_JQL in Vercel)');
  const run = (await q('INSERT INTO runs (service, task, trigger) VALUES ($1,$2,$3) RETURNING id', ['jira', 'Sync issues', trigger]))[0];
  let count = 0, error = null;
  try {
    const rows = (await fetchRaw()).map(toRecord).filter((r) => r.key);
    count = rows.length;
    if (rows.length) {
      await q(
        `INSERT INTO records (id, kind, key, data)
         SELECT id, 'jira', id2, data::jsonb FROM unnest($1::text[], $2::text[], $3::text[]) AS t(id, id2, data)
         ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, key = EXCLUDED.key, updated_at = now()`,
        [rows.map((r) => 'jira_' + r.key), rows.map((r) => r.key), rows.map((r) => JSON.stringify(r))],
      );
    }
    await q(`DELETE FROM records WHERE kind='jira' AND NOT (id = ANY($1::text[]))`, [rows.map((r) => 'jira_' + r.key)]);
    await setSetting('jira:last', { at: new Date().toISOString(), count });
  } catch (e) {
    error = String(e?.message || e).slice(0, 500);
  }
  await q('UPDATE runs SET finished_at=now(), found=$2, added=$2, error=$3 WHERE id=$1', [run.id, count, error]);
  return { count, error };
}

/* ---- "Take to tasks": the only write to Jira. A rival feature becomes an issue under the hub epic, assigned, in Research. ---- */
const HUB_EPIC = /(^|[^a-zа-яё])(хаб|hub)([^a-zа-яё]|$)/i;

async function jiraApi(path, body) {
  const auth = 'Basic ' + Buffer.from(`${process.env.JIRA_EMAIL}:${process.env.JIRA_API_TOKEN}`).toString('base64');
  const r = await fetch(`${base()}/rest/api/3/${path}`, {
    method: body ? 'POST' : 'GET', headers: { authorization: auth, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({})); // a transition answers 204 with no body
  if (!r.ok) throw new Error(`Jira ${r.status}: ${(j.errorMessages || []).join('; ') || (j.errors && Object.values(j.errors).join('; ')) || r.statusText}`);
  return j;
}

/** Ids of the statuses behind a board column of that name: a column "Research" may hold a status called something else. */
async function columnStatuses(project, column) {
  try {
    const auth = 'Basic ' + Buffer.from(`${process.env.JIRA_EMAIL}:${process.env.JIRA_API_TOKEN}`).toString('base64');
    const get = async (path) => (await fetch(`${base()}/rest/agile/1.0/${path}`, { headers: { authorization: auth, accept: 'application/json' } })).json();
    for (const b of (await get(`board?projectKeyOrId=${encodeURIComponent(project)}`)).values || []) {
      const col = ((await get(`board/${b.id}/configuration`)).columnConfig?.columns || []).find((c) => String(c.name).trim().toLowerCase() === column);
      if (col) return col.statuses.map((s) => String(s.id));
    }
  } catch { /* no board access: the status name is still tried */ }
  return [];
}

/** Env (all optional): JIRA_HUB_EPIC (epic key), JIRA_ASSIGNEE (display name), JIRA_RESEARCH_STATUS. */
export async function createTask({ summary, description }) {
  if (!(base() && process.env.JIRA_EMAIL && process.env.JIRA_API_TOKEN)) throw new Error('Jira is not configured (set JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN in Vercel)');
  const title = String(summary || '').replace(/\s+/g, ' ').trim().slice(0, 250);
  if (!title) throw new Error('The task has no title');

  // Everything is looked up before the issue is created, so a wrong name leaves nothing half-made in Jira.
  let epic = String(process.env.JIRA_HUB_EPIC || '').trim();
  if (!epic) {
    const p = projectRef().replace(/"/g, '');
    const found = (await jiraApi('search/jql', { jql: `${p ? `project = "${p}" AND ` : ''}issuetype = Epic ORDER BY created ASC`, maxResults: 100, fields: ['summary'] })).issues || [];
    const hubs = found.filter((i) => HUB_EPIC.test(i.fields?.summary || ''));
    epic = (hubs.find((i) => /^(хаб|hub)$/i.test(i.fields.summary.trim())) || hubs[0])?.key;
    if (!epic) throw new Error('No epic named Хаб / Hub was found in Jira (or set JIRA_HUB_EPIC to its key)');
  }
  const project = epic.split('-')[0];

  const name = String(process.env.JIRA_ASSIGNEE || 'Anna Malkova').trim();
  const people = await jiraApi(`user/assignable/search?project=${encodeURIComponent(project)}&query=${encodeURIComponent(name)}`);
  const person = people.find((u) => String(u.displayName).toLowerCase() === name.toLowerCase()) || (people.length === 1 ? people[0] : null);
  if (!person) throw new Error(`Jira user "${name}" was not found in project ${project} (set JIRA_ASSIGNEE to the exact name in Jira)`);

  const types = ((await jiraApi(`project/${encodeURIComponent(project)}`)).issueTypes || []).filter((t) => !t.subtask && !(t.hierarchyLevel > 0));
  const type = types.find((t) => /^(task|задача)$/i.test(t.name)) || types[0];
  if (!type) throw new Error(`Project ${project} has no task issue type`);

  const paragraphs = String(description || '').split('\n').filter(Boolean).map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
  const { key } = await jiraApi('issue', { fields: {
    project: { key: project }, parent: { key: epic }, issuetype: { id: type.id }, summary: title, assignee: { accountId: person.accountId },
    ...(paragraphs.length ? { description: { type: 'doc', version: 1, content: paragraphs } } : {}),
  } });

  const out = { key, url: `${base()}/browse/${key}`, warning: '' };
  const column = String(process.env.JIRA_RESEARCH_STATUS || 'Research').trim().toLowerCase();
  try {
    const list = (await jiraApi(`issue/${key}/transitions`)).transitions || [];
    let move = list.find((t) => [t.to?.name, t.name].some((n) => String(n).toLowerCase() === column));
    if (!move) {
      const ids = await columnStatuses(project, column);
      move = list.find((t) => ids.includes(String(t.to?.id)));
    }
    if (move) await jiraApi(`issue/${key}/transitions`, { transition: { id: move.id } });
    else out.warning = `${key} was created, but it could not be moved to "${column}". Available: ${list.map((t) => t.to?.name || t.name).join(', ') || 'none'}. Move it by hand or set JIRA_RESEARCH_STATUS.`;
  } catch (e) {
    out.warning = `${key} was created, but moving it to "${column}" failed: ${e.message}`;
  }
  return out;
}

export async function jiraStatus() {
  return { configured: jiraConfigured(), last: await getSetting('jira:last', null), base: base() };
}
