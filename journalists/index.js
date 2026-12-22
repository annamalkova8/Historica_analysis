// Journalist search: science, technology and culture/history journalists (Estonia first) who could write about Historica.
// Only journalists whose e-mail address is publicly listed are added, so every new row can be contacted right away.
import { today, str, normName, HISTORICA, JSON_ONLY } from '../_lib/shared.js';
import { sameJournalist } from '../_lib/dedupe.js';

const EMAIL_RE = /^[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}$/i;
const cleanEmail = (v) => String(v || '').trim().replace(/^mailto:/i, '').toLowerCase();

export default {
  id: 'journalists',
  title: 'Journalist search',
  collection: 'journalists',
  description: 'Science, technology and culture/history journalists (Estonia first) with a publicly listed e-mail, who could write about Historica as an Estonian digital-history project.',
  profile: `${HISTORICA}
Historica is run by an Estonian nonprofit. PR goal: independent media coverage (an article, interview or podcast) that
can be used as social proof with universities, Wikipedia/DARIAH-type partners and funders.
Story angles: (1) an Estonian nonprofit makes world history interactive; (2) digital humanities - how technology changes the way
we study and visualise history; (3) education - interactive historical maps in teaching; (4) open data - Wikipedia and open
historical data used to reconstruct the past; (5) AI and history.
Target journalists: science journalists, technology/innovation journalists, culture and history journalists.
A journalist interested in digital innovation can be a better match than a history specialist. Estonian outlets first
(ERR Novaator, Postimees, Sirp, Levila, Delfi, Eesti Paevaleht / Ohtuleht, Horisont, Eesti Ekspress), then international
science / digital-humanities / history media.`,
  sources: [
    { name: 'ERR Novaator', check_url: 'https://novaator.err.ee/', notes: 'Estonian public broadcaster science portal; authors and editors on article pages and the contacts page.' },
    { name: 'Postimees (science, technology, culture)', check_url: 'https://www.postimees.ee/', notes: 'Journalists covering science, education, technology and culture; staff contacts page.' },
    { name: 'Sirp (culture and humanities weekly)', check_url: 'https://www.sirp.ee/', notes: 'Editors and authors on humanities, research and society; contacts page.' },
    { name: 'Levila', check_url: 'https://www.levila.ee/', notes: 'Culture and long-read portal; authors and editors.' },
    { name: 'Delfi / Eesti Paevaleht / Ohtuleht', check_url: 'https://www.ohtuleht.ee/', notes: 'Technology, innovation and general-audience journalists.' },
    { name: 'Horisont and Eesti Ekspress (popular science)', check_url: 'https://horisont.ee/', notes: 'Popular-science magazine editors and authors.' },
    { name: 'Research in Estonia and Estonian research press contacts', check_url: 'https://researchinestonia.eu/', notes: 'Science communication contacts, journalists who cover Estonian universities and research.' },
    { name: 'International digital humanities and history media', check_url: 'https://www.historytoday.com/', notes: 'Journalists who write about digital humanities, history and technology (English-language).' },
  ],
  queries: [
    'Estonian science journalists who write about digital humanities, history or technology contact email',
    'Estonian technology and innovation journalists who cover nonprofits and startups contact email',
    'Estonian culture and history journalists who write about education, heritage or research',
    'journalists who write about interactive historical maps or digital history projects',
    'science and technology journalists Baltic states open data Wikipedia history',
  ],
  system(profile) {
    return `You are a PR research assistant helping a small project find journalists to pitch.
Project profile:

${profile}

You have a web search tool. Find REAL, currently active journalists, editors or science communicators relevant to the profile
who could write about the project. Today is ${today()}.

For each journalist output a JSON object with exactly these fields:
- "name": full name of the person
- "outlet": media outlet or organisation
- "role": role, e.g. "Science journalist", "News editor", "Culture editor"
- "beat": "Science" | "Technology" | "Culture / history" | "Education" | "Other"
- "country": country of the outlet
- "email": the e-mail address exactly as it is published on an outlet / author / contacts page - NEVER guess or construct one from a name pattern
- "profile_url": URL of the page where the person and the e-mail are shown (author page, staff list, contacts page)
- "recent_topics": one short phrase on what they recently wrote that fits (or "unknown")
- "priority": "Very high" | "High" | "Medium"
- "angle": one sentence: the best story angle to pitch this person
- "note": one sentence on why this person fits

Rules: only include people whose e-mail address you actually saw published. Skip generic desks such as info@ or news@ unless it is the only contact of a named editor. No made-up people. Prefer journalists working at Estonian outlets, then international ones.

${JSON_ONLY}`;
  },
  sourcePrompt(s) {
    return `Look at this outlet or directory and find individual journalists, editors or science communicators who fit our profile and have a published e-mail:

Source: ${s.name}
URL: ${s.check_url}
Notes: ${s.notes || ''}

Search the web, including that URL and the staff / author / contacts pages. Follow the output format exactly.`;
  },
  queriesPrompt(qs) {
    return `Search the web for relevant journalists using these angles:

${qs.map((x) => `- ${x}`).join('\n')}

Follow the output format exactly.`;
  },
  accept: (it) => !!it.name && !!it.outlet && EMAIL_RE.test(cleanEmail(it.email)) && !/^(info|news|toimetus|press|contact|hello|office)@/i.test(cleanEmail(it.email)),
  key: (it) => cleanEmail(it.email) || normName(`${it.name} ${it.outlet}`),
  similar: sameJournalist,
  toRecord(it, taskName) {
    const pr = ['Very high', 'High', 'Medium'].includes(it.priority) ? it.priority : 'Medium';
    const beat = ['Science', 'Technology', 'Culture / history', 'Education', 'Other'].includes(it.beat) ? it.beat : 'Other';
    return {
      name: str(it.name), outlet: str(it.outlet, ''), role: str(it.role, ''), beat, country: str(it.country, ''),
      email: cleanEmail(it.email), url: str(it.profile_url, '#'), topics: str(it.recent_topics, ''), priority: pr,
      angle: str(it.angle, ''), note: str(it.note, ''), source: taskName, status: 'Not started', date: '', published: 'No', articleUrl: '', comments: '',
    };
  },
};
