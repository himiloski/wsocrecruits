import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const sample = randomUUID();
const url = 'https://example.test/.netlify/functions/recruiting';
const configured = { WSOC_AIRTABLE_TOKEN: sample, REACT_APP_AIRTABLE_BASE_ID: 'example' };
async function setup(t, env, get) {
  const previous = globalThis.Netlify;
  globalThis.Netlify = {env: {get: key => env[key]}};
  t.after(() => { globalThis.Netlify = previous; });
  t.mock.method(globalThis, 'fetch', get);
  return (await import('../netlify/functions/recruiting.mjs?case=' + randomUUID())).default;
}

test('site has no direct browser data connection', async () => {
  const src = await readFile(new URL('../src/App.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /api\.airtable\.com|REACT_APP_|Bearer |localStorage\.setItem/);
  assert.doesNotMatch(src, /PlayerModal|clickable-name|Highlight URL|Instagram Handle|Player Photo URL|Bio\/Notes/);
  assert.match(src, /fetch\('\/\.netlify\/functions\/recruiting'/);
});

test('fixed route rejects writes and parameters before fetching', async t => {
  const endpoint = await setup(t, configured, () => assert.fail());
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    assert.equal((await endpoint(new Request(url, {method}))).status, 405);
  }
  assert.equal((await endpoint(new Request(url+'?table=other'))).status, 400);
  assert.equal(fetch.mock.calls.length, 0);
});

test('missing configuration fails without a request', async t => {
  const endpoint = await setup(t, {}, () => assert.fail());
  assert.equal((await endpoint(new Request(url))).status, 503);
  assert.equal(fetch.mock.calls.length, 0);
});

test('errors never echo upstream details or authorization', async t => {
  const endpoint = await setup(t, configured, () => new Response(sample, {status:403}));
  const res = await endpoint(new Request(url));
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.ok(!(await res.text()).includes(sample));
});

test('pagination, linked cards, hidden fields, and request coalescing', async t => {
  const tables = {
    Players: [
      {id:'raw1',fields:{'Player Name':'Example One', Position:['GK'], 'Private field':sample, 'Bio/Notes':sample}},
      {id:'raw2',fields:{'Player Name':'Example Two','Grad Year':2027,'X Handle':'@example',
        'Instagram Handle':sample, Email:sample, Phone:sample, 'Guardian Email':sample,
        'Bio/Notes':sample, 'Highlight URL':'https://x.com/example/status/1', 'Player Photo URL':sample}},
      {id:'raw3',fields:{'Player Name':sample, Email:sample}}
    ],
    Commitments: [{id:'rawC',fields:{Player:['raw1'], 'Committed School':'Example', Internal:sample}}],
    Transfers: [{id:'rawT',fields:{Player:['raw2'], 'New School':'College', Status:'Current Cycle'}}],
    'Pre-Portal Announcements': [{id:'rawA',fields:{Player:['raw2'], 'Transfer Destination':['rawT']}}]
  };
  const endpoint = await setup(t, configured, async (u, init) => {
    assert.equal(u.origin, 'https://api.airtable.com');
    assert.equal(init.headers.Authorization, 'Bearer ' + sample);
    assert.equal(init.redirect, 'error');
    const key = decodeURIComponent(u.pathname.split('/').pop());
    if (key === 'Players') {
      assert.deepEqual(u.searchParams.getAll('fields[]'), ['Player Name', 'Position', 'Grad Year', 'Club Team']);
      if (!u.searchParams.has('offset')) return Response.json({records:tables.Players.slice(0,1), offset:'next+page'});
      assert.equal(u.searchParams.get('offset'), 'next+page');
      return Response.json({records:tables.Players.slice(1)});
    }
    return Response.json({ records: tables[key] });
  });
  const [first,second] = await Promise.all([endpoint(new Request(url)),endpoint(new Request(url))]);
  const data = await first.json();
  assert.equal(first.status, 200);
  assert.deepEqual(await second.json(), data);
  assert.deepEqual(await (await endpoint(new Request(url))).json(), data);
  assert.equal(fetch.mock.calls.length, 5);
  assert.equal(data.players.length, 2);
  assert.equal(data.totalPlayers, 3);
  assert.deepEqual(data.players[1].fields, {'Player Name':'Example Two', 'Grad Year':2027});
  assert.equal(data.commitments[0].fields.Player[0], data.players[0].id);
  assert.equal(data.prePortal[0].fields['Transfer Destination'][0], data.transfers[0].id);
  assert.equal(data.transfers[0].fields.Player[0], data.players[1].id);
  assert.ok(!JSON.stringify(data).includes(sample));
  assert.doesNotMatch(JSON.stringify(data), /raw[123CTA]/);
});
