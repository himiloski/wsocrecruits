import { setTimeout as pause } from 'node:timers/promises';

const listings = {
  commitments: ['Player', 'Status', 'Commitment Date', 'Committed School'],
  transfers: ['Player', 'Status', 'Transfer Date', 'Previous School', 'New School', 'Years of Eligibility'],
  prePortal: ['Player', 'Announcement Date', 'Current School', 'Expected Portal Window',
    'Years of Eligibility', 'Transfer Destination']
};
const card = ['Player Name', 'Position', 'Grad Year', 'Club Team'];
const profile = ['Highlight URL', 'Player Photo URL', 'X Handle', 'Instagram Handle', 'Email'];
const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };

function select(fields, names) {
  const publicFields = {};
  for (const key of names) {
    const v = fields[key];
    // Never forward nested data such as attachments or collaborators.
    if (typeof v === 'string' || typeof v === 'number' || (Array.isArray(v) &&
        v.every(item => typeof item === 'string' || typeof item === 'number'))) {
      publicFields[key] = v;
    }
  }
  return publicFields;
}

function publicData({ players, ...tables }) {
  const linked = new Set();
  const result = { totalPlayers: players.length, players: [] };
  const ids = new Map();
  const idFor = key => {
    if (!ids.has(key)) ids.set(key, String(ids.size + 1));
    return ids.get(key);
  };
  for (const [key, names] of Object.entries(listings)) {
    result[key] = [];
    for (const row of tables[key]) {
      const fields = select(row.fields, names);
      const player = fields.Player?.[0];
      if (!Array.isArray(fields.Player) || !player) continue;
      linked.add(player);
      fields.Player = [idFor(player)];
      if (key === 'prePortal') {
        const destination = fields['Transfer Destination'];
        if (Array.isArray(destination) && destination[0]) {
          fields['Transfer Destination'] = [idFor(destination[0])];
        } else {
          delete fields['Transfer Destination'];
        }
      }
      result[key].push({ id: idFor(row.id), fields });
    }
  }
  for (const row of players) {
    if (!linked.has(row.id)) continue;
    const fields = select(row.fields, card);
    // Only profiles already accessible from a listing have a detail view.
    if (profile.some(key => row.fields[key])) {
      Object.assign(fields, select(row.fields, [...profile, 'Bio/Notes']));
    }
    result.players.push({ id: idFor(row.id), fields });
  }
  return result;
}

async function readListings() {
  const env = name => Netlify.env.get(name);
  const token = env('WSOC_AIRTABLE_TOKEN');
  const base = env('REACT_APP_AIRTABLE_BASE_ID');
  if (!token || !base) throw new Error('Configuration unavailable');
  const sources = {
    players: env('REACT_APP_PLAYERS_TABLE_ID') || 'Players',
    commitments: env('REACT_APP_COMMITMENTS_TABLE_ID') || 'Commitments',
    transfers: env('REACT_APP_TRANSFERS_TABLE_ID') || 'Transfers',
    prePortal: env('REACT_APP_PREPORTAL_TABLE_ID') || 'Pre-Portal Announcements'
  };
  const tables = {};
  const signal = AbortSignal.timeout(25000);
  let next = 0;
  for (const [key, table] of Object.entries(sources)) {
    tables[key] = [];
    const url = new URL('https://api.airtable.com/v0/' + encodeURIComponent(base) + '/' + encodeURIComponent(table));
    const cursors = new Set();
    for (;;) {
      const wait = next - Date.now();
      if (wait > 0) await pause(wait, undefined, { signal });
      next = Date.now() + 225;
      const response = await fetch(url, {
        signal, redirect: 'error', headers: { Authorization: 'Bearer ' + token }
      });
      if (!response.ok) throw new Error('Upstream unavailable');
      const page = await response.json();
      if (!Array.isArray(page.records)) throw new Error('Invalid response');
      tables[key].push(...page.records);
      if (!page.offset) break;
      if (typeof page.offset !== 'string' || cursors.has(page.offset)) throw new Error('Invalid cursor');
      cursors.add(page.offset);
      url.searchParams.set('offset', page.offset);
    }
  }
  return publicData(tables);
}

let pending;
let cached;
let expires = 0;

export default async function recruiting(request) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET' } });
  if (new URL(request.url).search) return new Response(null, { status: 400, headers });
  try {
    if (!cached || Date.now() >= expires) {
      pending ??= readListings().then(data => {
        cached = JSON.stringify(data);
        expires = Date.now() + 300000;
      }).finally(() => { pending = undefined; });
      await pending;
    }
    const ttl = Math.max(1, Math.ceil((expires - Date.now()) / 1000));
    return new Response(cached, {
      headers: {
        ...headers, 'Content-Type': 'application/json; charset=utf-8',
        'Netlify-CDN-Cache-Control': 'public, durable, s-maxage=' + ttl + ', stale-while-revalidate=60'
      }
    });
  } catch {
    return Response.json({ error: 'Recruiting data is temporarily unavailable.' }, { status: 503, headers });
  }
}
