// Offline checks for the wizard. Touches no network and no Supabase
// account: everything here is either pure logic or reads repo files.
//
//   node test.mjs
//
// The important one is the three-way link compatibility check. The setup
// link format is implemented in app.js, tools/setup-link.js and the CLI;
// if they drift, the wizard hands out links the app silently rejects, and
// nothing else would catch it.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { buildSetupLink } from './src/link.js';
import { saveSetupFiles } from './src/setupfile.js';
import * as steps from './src/steps.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..');

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${detail}`); }
};

const URL_ = 'https://abcdefghijklmnop.supabase.co';
const KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.signature';

console.log('wizard: setup-link format');

const mine = buildSetupLink(URL_, KEY);
check('starts at the landing base', mine.startsWith('https://get.roamkeep.app/s#'));
check('config is in the fragment, not the query',
  mine.indexOf('#') < mine.indexOf('u=') && !mine.includes('?'));
check('carries v=1', mine.includes('v=1'));

// app.js's OWN parseSetupLink and buildSetupLink, cut out of the source and
// run here (4.11.1). This used to be a hand-copied mirror of the parser, so
// a change to the real one could leave every check below green; and the
// app's writer was never compared with the other two at all.
function cutFromApp(head) {
  const app = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8');
  const at = app.indexOf(head);
  if (at < 0) return null;
  let depth = 0, i = app.indexOf('{', at);
  for (; i < app.length; i++) {
    if (app[i] === '{') depth++;
    else if (app[i] === '}' && --depth === 0) break;
  }
  return app.slice(at, i + 1);
}
const appLink = (() => {
  const srcs = ['function parseSetupLink(text)', 'function privilegedKey(k)', 'function buildSetupLink(code)']
    .map(cutFromApp);
  if (srcs.some((s) => !s)) return null;
  return (sbUrl, sbKey) => new Function('SB_URL', 'SB_KEY', `
    const SETUP_LINK_BASE = 'https://get.roamkeep.app/s';
    ${srcs.join('\n')}
    return { parseSetupLink, buildSetupLink };`)(sbUrl, sbKey);
})();
check('app.js setup-link functions found', !!appLink, 'moved or renamed');
const parseSetupLink = appLink ? appLink(URL_, KEY).parseSetupLink : () => null;

const round = parseSetupLink(mine);
check('app.js parser accepts it', !!round);
check('url survives the round trip', round?.url === URL_);
check('anon key survives the round trip', round?.anonKey === KEY);
check('code is null when omitted', round?.code === null);

const withCode = parseSetupLink(buildSetupLink(URL_, KEY, 'ABC123XYZ789'));
check('invite code survives', withCode?.code === 'ABC123XYZ789');

check('trailing slash on the project URL is normalised',
  parseSetupLink(buildSetupLink(URL_ + '/', KEY))?.url === URL_);

// The app's own invite share must write the very same link.
if (appLink) {
  check('app.js buildSetupLink agrees with the wizard exactly',
    appLink(URL_, KEY).buildSetupLink(null) === mine);
  check('...and with an invite code',
    appLink(URL_, KEY).buildSetupLink('ABC123XYZ789') === buildSetupLink(URL_, KEY, 'ABC123XYZ789'));
}

// What the app must REFUSE (4.11.1). Each of these used to connect, or try.
{
  const frag = (u, k, extra = '') =>
    '#v=1&u=' + Buffer.from(u).toString('base64url') + '&k=' + encodeURIComponent(k) + extra;
  const jwt = (claims) => 'eyJhbGciOiJIUzI1NiJ9.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.sig';
  const refused = {
    'plain http': frag('http://abcdefghijklmnop.supabase.co', KEY),
    'user-info in the address': frag('https://name:pw@abcdefghijklmnop.supabase.co', KEY),
    'a query in the address': frag(URL_ + '/?x=1', KEY),
    'a fragment in the address': frag(URL_ + '/#x', KEY),
    'an unknown link version': '#v=2&u=' + Buffer.from(URL_).toString('base64url') + '&k=' + KEY,
    'an empty key': frag(URL_, '   '),
    'a secret key': frag(URL_, 'sb_secret_abc123'),
    'a service_role JWT': frag(URL_, jwt({ role: 'service_role' })),
    'a code with odd characters': frag(URL_, KEY, '&c=' + encodeURIComponent('A<B')),
  };
  for (const [what, link] of Object.entries(refused)) {
    check(`app refuses ${what}`, parseSetupLink(link) === null);
  }
  check('app accepts an anon-role JWT', parseSetupLink(frag(URL_, jwt({ role: 'anon' })))?.url === URL_);
  check('app accepts a self-hosted address with a path',
    parseSetupLink(frag('https://family.example.org/supabase/', KEY))?.url === 'https://family.example.org/supabase');
  let threw = false;
  try { buildSetupLink(URL_, 'sb_secret_abc123'); } catch { threw = true; }
  check('the wizard refuses to write a link with a secret key', threw);
  let toolErr = '';
  try {
    execFileSync(process.execPath, [path.join(REPO, 'tools', 'setup-link.js'), '--url', URL_,
      '--key', jwt({ role: 'service_role' })], { encoding: 'utf8', cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) { toolErr = String(e.stderr || ''); }
  check('tools/setup-link.js refuses a service_role key', /secret \(service-role\) key/.test(toolErr), toolErr.slice(0, 80));
}

// Three-way agreement: the wizard and the bootstrap tool must emit the
// byte-identical link, or one of them is producing something the app
// treats differently.
{
  const out = execFileSync(process.execPath,
    [path.join(REPO, 'tools', 'setup-link.js'), '--url', URL_, '--key', KEY],
    { encoding: 'utf8', cwd: REPO });
  const fromTool = (out.match(/^https:\/\/get\.roamkeep\.app\/s#.+$/m) || [])[0];
  check('tools/setup-link.js emits a link', !!fromTool);
  check('wizard and tools/setup-link.js agree exactly', fromTool === mine,
    fromTool ? `\n        tool: ${fromTool.slice(0, 70)}\n        cli : ${mine.slice(0, 70)}` : '');

  // The wrong-project warning must stay rare to stay read. An explicit
  // --url is a deliberate choice, so it fires only when the project was
  // inferred from deploy.config.json — if it starts firing here it will
  // fire on every run and be tuned out exactly when it matters.
  check('no wrong-project warning when --url is explicit',
    !/DIFFERENT project/.test(out));
  check('the link names its project before the QR, not after',
    out.indexOf('Project :') > -1 && out.indexOf('Project :') < out.search(/[█▀▄]/));
}

console.log('\nwizard: repo inputs');

const schema = steps.readSchema();
check('schema.sql is readable', schema.length > 1000);
check('schema has the core tables',
  ['keeps', 'keep_members', 'checkins', 'keep_places', 'location_history']
    .every((t) => schema.includes(t)));
check('schema has the RPCs the app needs',
  ['create_keep', 'join_keep_by_code', 'rotate_keep_code', 'remove_member']
    .every((f) => schema.includes(f)));
check('schema is idempotent enough to re-run',
  schema.includes('CREATE TABLE IF NOT EXISTS') && schema.includes('DROP POLICY IF EXISTS'));

const fn = steps.readFunction();
check('notify-checkin source is readable', fn.length > 500);
check('function targets the relay, not FCM directly',
  fn.includes('relayEndpoint') && !fn.includes('fcm.googleapis.com'));

// The wizard's check-in trigger once carried its own hand-written body with
// no x-roamkeep-webhook header, and since it runs after the schema it
// replaced the working trigger on every provision and --upgrade: notify-
// checkin answered 403 to every check-in, silently. It now takes the body
// from schema.sql; these pin both halves of that.
{
  const sql = steps.webhookSql();
  check('wizard webhook sends the x-roamkeep-webhook secret',
    sql.includes("'x-roamkeep-webhook'") && sql.includes('roamkeep_secrets'));
  check('wizard webhook reads the URL from roamkeep_meta, not a hardcoded one',
    sql.includes('FROM roamkeep_meta') && !/https:\/\/[a-z0-9]+\.supabase\.co/.test(sql));
  check('wizard webhook is taken verbatim from schema.sql',
    schema.replace(/\r\n/g, '\n').includes(
      sql.split('\n\n').find((s) => s.includes('CREATE OR REPLACE FUNCTION public.roamkeep_notify_checkin()'))));
  check('probeFunction takes the api client (it reads the secret)', steps.probeFunction.length >= 2);
  const stamp = (schema.match(/VALUES \(true, (\d+)\)\s*ON CONFLICT[\s\S]*?GREATEST\(roamkeep_meta\.schema_version, (\d+)\)/) || []);
  check('SCHEMA_VERSION matches the version schema.sql stamps',
    Number(stamp[1]) === steps.SCHEMA_VERSION && Number(stamp[2]) === steps.SCHEMA_VERSION,
    `schema.sql ${stamp[1]}/${stamp[2]}, steps.js ${steps.SCHEMA_VERSION}`);
  // The app offers owners an update when their server is behind this number.
  // Left behind, it stops offering one; run ahead, it offers an update that
  // the bundled engine cannot deliver.
  const appSrc = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8');
  const shipped = Number((appSrc.match(/const SHIPPED_SCHEMA = (\d+);/) || [])[1]);
  check('app.js SHIPPED_SCHEMA matches the version schema.sql stamps',
    shipped === Number(stamp[2]), `app.js ${shipped}, schema.sql ${stamp[2]}`);
}

console.log('\nwizard: landing assets');

const al = JSON.parse(fs.readFileSync(path.join(REPO, 'landing', '.well-known', 'assetlinks.json'), 'utf8'));
check('assetlinks targets the right package',
  al[0]?.target?.package_name === 'com.roamkeep.app');
check('assetlinks declares handle_all_urls',
  al[0]?.relation?.includes('delegate_permission/common.handle_all_urls'));
{
  const fps = al[0]?.target?.sha256_cert_fingerprints || [];
  const FP = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
  check('assetlinks lists at least one fingerprint', fps.length >= 1);
  check('every fingerprint is colon-separated uppercase SHA-256',
    fps.length > 0 && fps.every((f) => FP.test(f)),
    fps.filter((f) => !FP.test(f)).join(', '));
  check('no duplicate fingerprints', new Set(fps).size === fps.length);
  // Sideload and Play builds are signed with different keys — Play App
  // Signing re-signs — so both must be listed or App Links silently fail
  // on one channel. Two is the expected steady state.
  check('both signing channels covered (sideload + Play)', fps.length >= 2,
    fps.length === 1 ? '(only one — Play App Signing key missing?)' : '');
}

const landing = fs.readFileSync(path.join(REPO, 'landing', 'index.html'), 'utf8');
check('landing page has no way to exfiltrate the fragment',
  !/fetch\(|XMLHttpRequest|sendBeacon/.test(landing));

console.log('\nwizard: saved setup files');

// The terminal QR dies with the window, so these files are the only
// route back onto a family's own server. Exercised in a temp dir — the
// wizard writes to cwd, so the test must not run in the repo.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'roamkeep-setup-'));
  const cwd = process.cwd;
  process.cwd = () => tmp;
  try {
    const REF = 'abcdefghijklmnop';
    const linkWithKey = buildSetupLink(URL_, KEY);
    const r = await saveSetupFiles(REF, URL_, linkWithKey);

    check('setup files are written', r.ok === true, r.err || '');
    check('filenames carry the project ref so a second project cannot clobber the first',
      r.txt === `roamkeep-setup-${REF}.txt` && r.png === `roamkeep-setup-${REF}.png`);

    const saved = fs.readFileSync(path.join(tmp, r.txt), 'utf8');
    // The whole point of the file: the link must survive verbatim, since
    // a user copy-pastes it straight into the Connect screen.
    check('the .txt carries the link byte-identically', saved.includes(linkWithKey));
    check('parsing the link back out of the .txt yields the same project',
      parseSetupLink((saved.match(/^https:\/\/get\.roamkeep\.app\/s#.+$/m) || [])[0])?.url === URL_);
    check('the .txt names the anon key, and warns off service_role',
      /anon/.test(saved) && /service_role/.test(saved));
    // Prose only. The link and the recovery command are single
    // unbreakable tokens — wrapping either would corrupt a copy-paste.
    {
      const long = saved.split('\n')
        .filter((l) => !/https:\/\/|node tools\//.test(l))
        .filter((l) => l.length > 90);
      check('no prose line runs past 90 columns', long.length === 0, long[0] || '');
    }

    const pngBytes = fs.readFileSync(path.join(tmp, r.png));
    check('the QR image is a real PNG', pngBytes.subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));
    check('the QR image is not a blank placeholder', pngBytes.length > 500);

    // A finished setup must not be reported as a failure because the
    // directory happened to be read-only.
    process.cwd = () => path.join(tmp, 'does-not-exist');
    const bad = await saveSetupFiles(REF, URL_, linkWithKey);
    check('an unwritable directory is reported, not thrown',
      bad.ok === false && typeof bad.err === 'string' && bad.err.length > 0);
  } finally {
    process.cwd = cwd;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log('\nwizard: resume advice');

// `--from N` is advice the wizard gives its own user, and getting it wrong
// fails silently in the worst way: every remaining step passes and the run
// still ends by asking for yet another run. That is exactly what happened
// with `--from 9`, which skipped the anon-key read and so could never
// produce the setup link the whole wizard exists to print.
{
  const src = fs.readFileSync(path.join(REPO, 'cli', 'src', 'index.js'), 'utf8');

  const stepNums = [...src.matchAll(/\bstep\(\s*(\d+),/g)].map((m) => Number(m[1]));
  const maxStep = Math.max(...stepNums);
  check('the wizard has a numbered step list', stepNums.length >= 8 && maxStep >= 9);

  // Comments get scanned along with the strings. That is deliberate: a
  // comment naming a step that does not exist is stale documentation of
  // the same fact, and worth failing on.
  const advised = [...src.matchAll(/--from (\d+)/g)].map((m) => Number(m[1]));
  const bogus = advised.filter((n) => !stepNums.includes(n));
  check('every --from the wizard suggests names a real step',
    advised.length > 0 && bogus.length === 0, bogus.join(', '));

  // The anon key is what the setup link carries, and reading it is a read,
  // not an action — there is no such thing as having already done it. So it
  // must be exempt from --from, or any resume past it is a dead end.
  const keyStep = Number((src.match(/step\((\d+), 'Reading the project API keys'/) || [])[1]);
  check('the anon-key read is a numbered step', Number.isInteger(keyStep));
  const keyCall = src.slice(src.indexOf(`step(${keyStep}, 'Reading the project API keys'`), -1).slice(0, 800);
  check('the anon-key read is exempt from --from, so a resume past it still prints the link',
    /\{\s*always:\s*true\s*\}/.test(keyCall));

  // The wizard told owners to resume with `npx create-roamkeep-server`, a
  // package that has never been published — the registry answers 404. It
  // failed at the worst possible moment: mid-setup, with the wizard's own
  // output as the only instruction to hand.
  //
  // Comments may name it (the header explains why not to use it, and SELF
  // returns it when genuinely running under npx). A hardcoded occurrence in
  // a string that reaches the user may not.
  {
    const strings = src
      .split('\n')
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))      // drop comment lines
      .join('\n');
    const hardcoded = [...strings.matchAll(/npx create-roamkeep-server/g)].length;
    // One legitimate occurrence: the SELF branch that returns it.
    check('resume advice is derived, not a hardcoded npx command',
      hardcoded <= 1,
      hardcoded > 1 ? `${hardcoded} occurrences outside comments — use SELF` : '');
    check('SELF derives the invocation from how the process was launched',
      /const SELF = \(\(\) =>/.test(src) && /npm_lifecycle_event/.test(src));
  }
}

console.log('\nengine: shared with the app');

// engine.js is the provisioning logic the app's phone setup runs too. The
// app has no Node, so a single Node built-in here would work in the wizard
// and fail only on a phone, mid-setup, for a family that cannot debug it.
{
  const src = fs.readFileSync(path.join(HERE, 'src', 'engine.js'), 'utf8');
  check('engine imports nothing (no Node built-ins, no packages)', !/^\s*import\s/m.test(src));
  check('engine never touches Buffer, process, require or fs',
    !/\bBuffer\.|\bprocess\.|\brequire\(|\bfs\./.test(src));
}

const engine = await import('./src/engine.js');

// The multipart body is built as a string (so the phone's native HTTP can
// send it). Node's own form parser is the independent judge of whether it
// is well formed — the spike proved Supabase accepts FormData, and this
// proves the string parses the way FormData's output does.
{
  const unicode = '// arrive — leave · 🧪\nexport default 1;\n';
  const { body, contentType } = engine.multipart([
    { name: 'metadata', content: JSON.stringify({ name: 'x', verify_jwt: false }) },
    { name: 'file', filename: 'index.ts', content: unicode, contentType: 'application/typescript' },
    { name: 'file', filename: 'deno.json', content: '{"imports":{}}', contentType: 'application/typescript' },
  ]);
  const form = await new Request('http://local.test/', {
    method: 'POST', headers: { 'content-type': contentType }, body,
  }).formData();
  check('multipart: metadata field round-trips', form.get('metadata') === JSON.stringify({ name: 'x', verify_jwt: false }));
  const files = form.getAll('file');
  check('multipart: both files arrive, named', files.length === 2 && files[0].name === 'index.ts' && files[1].name === 'deno.json');
  check('multipart: file content survives byte-for-byte, non-ASCII included', (await files[0].text()) === unicode);
}

// What deployFunction actually sends, captured from a fake transport.
{
  const seen = [];
  const http = async (req) => { seen.push(req); return { status: 201, text: '{"slug":"notify-checkin"}' }; };
  const api = engine.createClient({ token: 'sbp_test_token_0000000000', http });
  const fns = steps.readFunctions();
  await api.deployFunction('abcdefghijklmnop', 'notify-checkin', fns['notify-checkin'].files, fns['notify-checkin'].importMap);
  const req = seen[0];
  check('deploy: POST to /functions/deploy?slug=…',
    req.method === 'POST' && req.url === 'https://api.supabase.com/v1/projects/abcdefghijklmnop/functions/deploy?slug=notify-checkin');
  check('deploy: bearer token sent', req.headers.Authorization === 'Bearer sbp_test_token_0000000000');
  const form = await new Request('http://local.test/', {
    method: 'POST', headers: { 'content-type': req.headers['Content-Type'] }, body: req.body,
  }).formData();
  const meta = JSON.parse(form.get('metadata'));
  check('deploy: metadata as proven by the spike (index.ts, verify_jwt false, deno.json import map)',
    meta.name === 'notify-checkin' && meta.entrypoint_path === 'index.ts'
      && meta.verify_jwt === false && meta.import_map_path === 'deno.json');
  check('deploy: sends the function\'s own files',
    form.getAll('file').map((f) => f.name).sort().join(',') === 'deno.json,index.ts');
}

{
  const fns = steps.readFunctions();
  check('readFunctions covers every function', engine.FUNCTIONS.every((s) => fns[s]?.files?.length > 0));
  check('notify-places has no import map', fns['notify-places'].importMap === undefined);

  const deployed = [];
  const api = { deployFunction: async (ref, slug) => { deployed.push(slug); } };
  await engine.deployFunctions(api, 'ref', fns);
  check('deployFunctions deploys both', deployed.join(',') === engine.FUNCTIONS.join(','));
  let threw = false;
  try { await engine.deployFunctions(api, 'ref', { 'notify-checkin': fns['notify-checkin'] }); } catch { threw = true; }
  check('deployFunctions refuses a missing function source rather than skipping it', threw);
}

{
  const keys = (list) => ({ getApiKeys: async () => list });
  check('client key: legacy anon preferred',
    await engine.getClientKey(keys([{ name: 'default', api_key: 'sb_publishable_x' }, { name: 'anon', api_key: 'eyJanon' }], 'r')) === 'eyJanon');
  check('client key: falls back to sb_publishable_ when no anon key is issued',
    await engine.getClientKey(keys([{ name: 'default', api_key: 'sb_publishable_x' }, { name: 'default', api_key: 'sb_secret_y' }])) === 'sb_publishable_x');
  let threw = false;
  try { await engine.getClientKey(keys([{ name: 'default', api_key: 'sb_secret_y' }])); } catch { threw = true; }
  check('client key: never hands out a secret key', threw);
}

// The sign-up window both shells leave behind.
{
  const sql = [];
  const api = (rows) => ({ query: async (ref, q) => { sql.push(q); return rows; } });
  const until = await engine.openSignupWindow(api([{ signups_open_until: '2026-10-09T00:00:00Z' }]), 'r', 7);
  check('sign-up window: closes with a 7-day opening', /signups_closed = true/.test(sql[0]) && /interval '7 days'/.test(sql[0]));
  check('sign-up window: never on a server a family already uses', /not exists \(select 1 from keeps\)/.test(sql[0]));
  check('sign-up window: reports when it ends', until === '2026-10-09T00:00:00Z');
  check('sign-up window: null when a family was already there', await engine.openSignupWindow(api([]), 'r', 7) === null);
  let threw = 0;
  for (const bad of [0, 31, 2.5, '7; drop table keeps']) {
    try { await engine.openSignupWindow(api([]), 'r', bad); } catch { threw++; }
  }
  check('sign-up window: refuses anything but 1-30 whole days (it is interpolated into SQL)', threw === 4);
}

// A cold function answers 404/5xx for a while; the phone has nobody to
// re-run a step, so the probe waits it out — and still gives up eventually.
{
  let calls = 0;
  const api = {
    query: async () => [{ webhook_secret: 's' }],
    http: async (req) => { calls++; return { status: req.url.endsWith('notify-checkin') && calls < 3 ? 404 : 200, text: 'ok' }; },
  };
  const out = await engine.probeFunctions(api, 'r', { attempts: 5, waitMs: 0, sleep: async () => {} });
  check('probe: waits out a cold start', out['notify-checkin'] === 200 && out['notify-places'] === 200 && calls === 4);
  const dead = { query: async () => [], http: async () => ({ status: 503, text: '' }) };
  let threw = false;
  try { await engine.probeFunctions(dead, 'r', { attempts: 3, waitMs: 0, sleep: async () => {} }); } catch { threw = true; }
  check('probe: gives up after its attempts', threw);
}

{
  const seen = [];
  const api = engine.createClient({ token: 't', http: async (req) => { seen.push(req); return { status: 201, text: '{"id":"o1","name":"Roamkeep"}' }; } });
  const org = await api.createOrganization('Roamkeep');
  check('createOrganization: POST /v1/organizations with a name',
    seen[0].method === 'POST' && seen[0].url.endsWith('/v1/organizations') && JSON.parse(seen[0].body).name === 'Roamkeep' && org.id === 'o1');
}

// One ordered list of setup steps, and the desktop wizard must keep calling
// every one of them. The phone runs setupSteps() as it is; the wizard runs
// the same functions as numbered steps of its own (manual fallbacks, --from).
// Two orderings of one sequence is how a step gets dropped from one shell.
{
  const ids = engine.setupSteps({ schemaSql: '', functions: {} }).map((s) => s.id);
  const WIZARD = {
    extensions: /steps\.enableExtensions\(/,
    schema: /steps\.applySchema\(/,
    verify: /steps\.verifySchema\(/,
    auth: /steps\.configureAuth\(/,
    webhook: /steps\.setProjectUrl\([\s\S]*steps\.createWebhook\([\s\S]*steps\.verifyWebhook\(/,
    functions: /steps\.deployFunctions\(/,
    probe: /steps\.probeFunction\(/,
    signups: /steps\.openSignupWindow\(/,
    key: /steps\.getAnonKey\(/,
  };
  // Scoped to main(), so a call that only the upgrade path makes cannot
  // satisfy a setup check, and the other way round below.
  const src = fs.readFileSync(path.join(HERE, 'src', 'index.js'), 'utf8');
  const wizard = src.slice(src.indexOf('async function main('));
  check('setup steps: the wizard knows every step the phone runs',
    ids.join(',') === Object.keys(WIZARD).join(','), `engine: ${ids.join(',')}`);
  const missing = Object.entries(WIZARD).filter(([, re]) => !re.test(wizard)).map(([id]) => id);
  check('setup steps: the wizard still calls each of them', missing.length === 0, missing.join(', '));

  const upIds = engine.upgradeSteps({ schemaSql: '', functions: {} }).map((s) => s.id);
  const UPGRADE = {
    extensions: /steps\.enableExtensions\(/,
    schema: /steps\.applySchema\(/,
    verify: /steps\.verifySchema\(/,
    webhook: /steps\.setProjectUrl\([\s\S]*steps\.createWebhook\([\s\S]*steps\.verifyWebhook\(/,
    functions: /steps\.deployFunctions\(/,
    probe: /steps\.probeFunction\(/,
    signups: /steps\.handOverSignups\([\s\S]*steps\.applyPasswordRules\(/,
  };
  const upgrade = src.slice(src.indexOf('async function runUpgrade('), src.indexOf('async function main('));
  check('update steps: the wizard\'s --upgrade knows every step the phone runs',
    upIds.join(',') === Object.keys(UPGRADE).join(','), `engine: ${upIds.join(',')}`);
  const upMissing = Object.entries(UPGRADE).filter(([, re]) => !re.test(upgrade)).map(([id]) => id);
  check('update steps: --upgrade still calls each of them', upMissing.length === 0, upMissing.join(', '));
  check('update steps: --upgrade refuses unsuitable databases first', /steps\.checkUpgradeable\(/.test(upgrade));
}

// Handing the sign-up switch to the app: the app's gate is closed BEFORE
// GoTrue's is opened, so there is never a moment with both open.
{
  const seen = [];
  const api = (disabled) => ({
    getAuthConfig: async () => ({ disable_signup: disabled }),
    query: async (ref, q) => { seen.push('close:' + /signups_closed = true, signups_open_until = null/.test(q)); return []; },
    updateAuthConfig: async (ref, patch) => { seen.push('open:' + JSON.stringify(patch)); },
  });
  check('hand-over: nothing to do when the dashboard switch is on', await engine.handOverSignups(api(false), 'r') === 'app' && seen.length === 0);
  const out = await engine.handOverSignups(api(true), 'r');
  check('hand-over: closes the app\'s gate, then reopens GoTrue\'s, in that order',
    out === 'handed-over' && seen.join(' ') === 'close:true open:{"disable_signup":false}', seen.join(' '));
  seen.length = 0;
  const failing = { ...api(true), query: async () => { throw new Error('db down'); } };
  let threw = false;
  try { await engine.handOverSignups(failing, 'r'); } catch { threw = true; }
  check('hand-over: if closing the app\'s gate fails, GoTrue\'s is left shut', threw && seen.length === 0);
}

// The server's password rules (4.11.3): at least 8 characters, raised and
// never lowered, and the current password needed to change it. Set at setup
// and on every update, whose signups step runs them.
{
  const patches = [];
  const api = (min, cur) => ({
    getAuthConfig: async () => ({ password_min_length: min, mailer_autoconfirm: true,
      security_update_password_require_current_password: cur }),
    updateAuthConfig: async (ref, patch) => { patches.push(JSON.stringify(patch)); },
  });
  const both = '{"password_min_length":8,"security_update_password_require_current_password":true}';
  await engine.applyPasswordRules(api(6, false), 'r');
  check('passwords: Supabase\'s defaults (6, no current password) are tightened', patches.join() === both, patches.join());
  patches.length = 0;
  await engine.applyPasswordRules(api(12, false), 'r');
  check('passwords: an owner\'s longer minimum is kept',
    patches.join() === '{"security_update_password_require_current_password":true}', patches.join());
  patches.length = 0;
  await engine.applyPasswordRules(api(8, true), 'r');
  check('passwords: nothing is written when the rules already hold', patches.length === 0, patches.join());
  patches.length = 0;
  await engine.configureAuth(api(6, false), 'r');
  check('passwords: setup sets them, in the same write as confirmations off',
    patches.join() === '{"mailer_autoconfirm":true,"password_min_length":8,"security_update_password_require_current_password":true}',
    patches.join(' '));
  patches.length = 0;
  const signups = engine.upgradeSteps({ schemaSql: '', functions: {} }).find((s) => s.id === 'signups');
  await signups.run({ ...api(6, false), query: async () => [] }, 'r');
  check('passwords: an update sets them', patches.includes(both), patches.join(' '));
}

// The app's own rule (passwordProblem), its real source run against the
// real list: every place that sets a password goes through it.
{
  // LF whatever the checkout: the end is found by a newline pattern, and a
  // CRLF working copy (git's autocrlf on Windows) never matched it.
  const app = fs.readFileSync(path.join(HERE, '..', 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const start = app.indexOf('  async function passwordProblem(');
  const end = app.indexOf('\n  }\n', start) + 4;
  const list = new Set(fs.readFileSync(path.join(HERE, '..', 'data', 'common-passwords.txt'), 'utf8').split(/\r?\n/).filter(Boolean));
  const loadBundle = async () => ({ isCommon: (p) => list.has(String(p).toLowerCase()) });
  const passwordProblem = new Function('loadBundle', app.slice(start, end) + '\nreturn passwordProblem;')(loadBundle);
  const ok = async (pw, email) => (await passwordProblem(pw, email)) === null;
  check('passwords: 7 characters are refused', !(await ok('Xq7!pLm', 'a@b.c')));
  check('passwords: a common one is refused, whatever its case', !(await ok('Password1', 'a@b.c')) && !(await ok('ILOVEYOU', 'a@b.c')));
  check('passwords: one containing the email\'s name is refused', !(await ok('olivia-2026x', 'olivia@example.com')));
  check('passwords: one containing the app\'s name is refused', !(await ok('MyRoamkeep!', 'a@b.c')));
  check('passwords: an ordinary passphrase is accepted', await ok('purple tractor sandwich', 'olivia@example.com'));
  check('passwords: no character-mixing rule (lower-case words are fine)', await ok('quietlantern', 'a@b.c'));
  // The app logs a warning when the list can't load. Captured here and
  // checked, rather than printed: a stack trace in the release log reads
  // like a failure (4.11.3-rc3 build).
  {
    const noList = new Function('loadBundle', app.slice(start, end) + '\nreturn passwordProblem;')(
      async () => { throw new Error('missing'); });
    const warn = console.warn;
    const warned = [];
    console.warn = (...a) => { warned.push(a.map(String).join(' ')); };
    let common, short;
    try {
      common = await noList('Password1', 'a@b.c');
      short = await noList('short', 'a@b.c');
    } finally {
      console.warn = warn;
    }
    check('passwords: if the list fails to load, the other rules still hold, and it says so',
      common === null && short !== null && warned.length === 1 && warned[0].startsWith('pwcheck'),
      warned.join(' | '));
  }
  const calls = (app.match(/await passwordProblem\(/g) || []).length;
  check('passwords: sign-up, Change password, a reset code and owner recovery all use it', calls === 4, `${calls} call sites`);
  check('passwords: Change password sends the current password',
    /updateUser\(\{ password: a, current_password: cur \}\)/.test(app));
  check('passwords: the list holds the 5,000 most common, lower-cased, 8 or more characters',
    list.size === 5000 && [...list].every((w) => w.length >= 8 && w === w.toLowerCase()));
}

// What an update refuses to touch.
{
  const api = (keeps, version) => ({
    query: async (ref, q) => {
      if (q.includes("to_regclass('public.keeps')")) return [{ keeps }];
      if (q.includes("to_regclass('public.roamkeep_meta')")) return [{ present: version !== null }];
      return [{ schema_version: version }];
    },
  });
  const a = await engine.checkUpgradeable(api(false, null), 'r');
  check('update: refuses a database with no keeps table (not Roamkeep, or pre-v9)', !a.ok && a.reason === 'not-roamkeep');
  const b = await engine.checkUpgradeable(api(true, engine.SCHEMA_VERSION + 1), 'r');
  check('update: refuses a database newer than this engine', !b.ok && b.reason === 'newer');
  const c = await engine.checkUpgradeable(api(true, 13), 'r');
  const d = await engine.checkUpgradeable(api(true, null), 'r');
  check('update: accepts an older or untracked keeps-era database', c.ok && c.version === 13 && d.ok && d.version === null);
}

// The whole phone sequence against a fake Management API: every step runs,
// in order, and it ends with the client key.
{
  const order = [];
  const http = async (req) => {
    const u = new URL(req.url);
    const p = u.pathname;
    const q = req.body ? (JSON.parse(req.body.startsWith('{') ? req.body : '{}').query || '') : '';
    let rows = [];
    if (p.endsWith('/database/query')) {
      if (q.includes('create trigger on_checkin_notify')) { /* part of 'webhook' */ }
      else if (/^create extension/i.test(q.trim())) order.push('extensions');
      else if (q.includes('ROAMKEEP_TEST_SCHEMA')) order.push('schema');
      else if (q.includes('information_schema.tables')) { order.push('verify'); rows = [{ tables: 6, rpcs: 5 }]; }
      else if (q.includes('to_regclass')) rows = [{ present: true }];
      else if (q.includes('select schema_version')) rows = [{ schema_version: engine.SCHEMA_VERSION }];
      else if (q.includes('update roamkeep_meta set project_url')) order.push('webhook');
      else if (q.includes('select project_url')) rows = [{ project_url: 'https://r.supabase.co' }];
      else if (q.includes('pg_trigger')) rows = [{ tgname: 'on_checkin_notify' }, { tgname: 'on_place_notify' }];
      else if (q.includes('sends_secret')) rows = [{ sends_secret: true }];
      else if (q.includes('webhook_secret')) rows = [{ webhook_secret: 's' }];
      else if (q.includes('signups_closed = true')) { order.push('signups'); rows = [{ signups_open_until: 'later' }]; }
    } else if (p.endsWith('/config/auth')) {
      if (req.method === 'PATCH') order.push('auth');
      rows = { mailer_autoconfirm: true };
    } else if (p.includes('/functions/deploy')) {
      order.push('functions:' + u.searchParams.get('slug'));
      rows = { slug: u.searchParams.get('slug') };
    } else if (u.host.endsWith('.supabase.co')) {
      order.push('probe:' + p.split('/').pop());
      return { status: 200, text: 'ok' };
    } else if (p.endsWith('/api-keys')) {
      order.push('key');
      rows = [{ name: 'anon', api_key: 'eyJanon' }];
    }
    return { status: 200, text: JSON.stringify(rows) };
  };
  const api = engine.createClient({ token: 't', http });
  const list = engine.setupSteps({ schemaSql: steps.readSchema() + '\n-- ROAMKEEP_TEST_SCHEMA', functions: steps.readFunctions() });
  let last;
  for (const s of list) last = await s.run(api, 'r');
  check('setup steps: run end to end, in order, ending with the client key',
    order.join(' ') === 'extensions extensions schema verify auth webhook functions:notify-checkin functions:notify-places '
      + 'probe:notify-checkin probe:notify-places signups key' && last === 'eyJanon',
    order.join(' '));
}

// Both Edge Functions' own secret lookup and comparison, cut out of the
// TypeScript and run against a stubbed database answer. Only a missing TABLE
// (a database from before v14) may leave the check open; a table without a
// usable secret in it fails closed, which before v18 it did not.
console.log('\nedge functions: the webhook secret check');
{
  const { transform } = await import('esbuild');
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const answers = {
    'a secret':            { data: { webhook_secret: 'expected' }, error: null },
    'no row':              { data: null, error: null },
    'a NULL secret':       { data: { webhook_secret: null }, error: null },
    'an empty secret':     { data: { webhook_secret: '' }, error: null },
    'no table (Postgres)': { data: null, error: { code: '42P01' } },
    'no table (PostgREST)': { data: null, error: { code: 'PGRST205' } },
    'a database outage':   { data: null, error: { code: '08006' } },
  };
  for (const fn of ['notify-checkin', 'notify-places']) {
    const src = fs.readFileSync(path.join(REPO, 'supabase', 'functions', fn, 'index.ts'), 'utf8');
    const start = src.indexOf('const SECRET_TTL_MS');
    const end = src.indexOf('\n}', src.indexOf('async function secretMatches')) + 2;
    if (start < 0 || end < 2) { check(`${fn}: secret helpers found`, false, 'moved or renamed'); continue; }
    const js = (await transform(src.slice(start, end), { loader: 'ts' })).code;
    const outcome = {};
    for (const [name, answer] of Object.entries(answers)) {
      const run = new AsyncFunction('sb', js + `
        try {
          const want = await webhookSecret(sb);
          if (want === null) return 'open';
          const ok = await secretMatches('expected', want);
          const wrong = await secretMatches('wrong', want);
          const none = await secretMatches(null, want);
          return ok && !wrong && !none ? 'checked' : 'BROKEN';
        } catch (e) { return 'refused'; }`);
      const sb = { from: () => ({ select: () => ({ maybeSingle: async () => answer }) }) };
      outcome[name] = await run(sb);
    }
    check(`${fn}: a stored secret is required and compared`, outcome['a secret'] === 'checked', outcome['a secret']);
    check(`${fn}: a table without a usable secret refuses (503)`,
      ['no row', 'a NULL secret', 'an empty secret'].every((k) => outcome[k] === 'refused'),
      JSON.stringify(outcome));
    check(`${fn}: only a missing table leaves the check open`,
      outcome['no table (Postgres)'] === 'open' && outcome['no table (PostgREST)'] === 'open',
      JSON.stringify(outcome));
    check(`${fn}: a database outage refuses (503)`, outcome['a database outage'] === 'refused', outcome['a database outage']);
  }
}

// The app's own place-arming code, cut out of app.js and run against a fake
// native bridge. The contract (the architecture notes, "the recurring bug"): the native
// side is handed the COMPLETE list, an empty one included, but never a list
// nobody has read; and a list counts as armed only once native says Play
// Services took it (4.11.1).
console.log('\napp: arming geofences from the place list');
{
  const app = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8');
  const cut = (head) => {
    const at = app.indexOf(head);
    if (at < 0) return null;
    let depth = 0, i = app.indexOf('{', at);
    for (; i < app.length; i++) {
      if (app[i] === '{') depth++;
      else if (app[i] === '}' && --depth === 0) break;
    }
    return app.slice(at, i + 1);
  };
  const sigSrc = cut('function placesSignature()');
  const armSrc = cut('async function rearmGeofencesFromPlaces(why, force)');
  if (!sigSrc || !armSrc) {
    check('place-arming functions found in app.js', false, 'moved or renamed');
  } else {
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    const scenario = async (S, answer) => {
      const calls = [];
      const NG = { armPlaces: async (arg) => { calls.push(arg.places.map((p) => p.id)); return answer; } };
      const run = new AsyncFunction('S', 'NG', `
        let _armedSig = null, _lastArmMs = 0;
        const ARM_THROTTLE_MS = 15000;
        const isNative = () => true, nativeGeo = () => NG, syncNativeAddPlace = async () => {};
        const console = { info() {}, warn() {} };
        ${sigSrc}
        ${armSrc}
        await rearmGeofencesFromPlaces('test', true);
        return { armedSig: _armedSig };`);
      const out = await run(S, NG);
      return { calls, armedSig: out.armedSig };
    };
    const home = { id: 'a', lat: 1, lng: 2, radius_m: 100, name: 'Home', icon: '🏠' };

    let r = await scenario({ places: [], _placesLoaded: true }, { armed: 0, ok: true });
    check('an empty list that was read reaches native (the prune case)',
      r.calls.length === 1 && r.calls[0].length === 0, JSON.stringify(r.calls));
    r = await scenario({ places: [] }, { armed: 0, ok: true });
    check('an empty list nobody has read does not', r.calls.length === 0, JSON.stringify(r.calls));
    r = await scenario({ places: [home], _placesLoaded: true }, { armed: 1, ok: true });
    check('a list Play Services accepted is recorded as armed',
      r.calls.length === 1 && r.armedSig === 'a:1:2:100:Home:🏠', String(r.armedSig));
    r = await scenario({ places: [home], _placesLoaded: true }, { armed: 0, ok: false });
    check('a list Play Services refused is not, so it is retried', r.armedSig === null, String(r.armedSig));
  }
}

// Sign-out and Disconnect, made offline. supabase-js resolves with an error
// and stops BEFORE clearing its stored session when the logout request
// fails on the network; the privacy page says Disconnect "clears the app's
// stored credentials". signOutHere must remove them either way (4.11.1).
console.log('\napp: signing out on this device');
{
  const app = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8');
  const at = app.indexOf('async function signOutHere()');
  let src = null;
  if (at >= 0) {
    let depth = 0, i = app.indexOf('{', at);
    for (; i < app.length; i++) {
      if (app[i] === '{') depth++;
      else if (app[i] === '}' && --depth === 0) break;
    }
    src = app.slice(at, i + 1);
  }
  if (!src) {
    check('signOutHere found in app.js', false, 'moved or renamed');
  } else {
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    for (const [label, answer] of [['offline', { error: { name: 'AuthRetryableFetchError' } }], ['online', { error: null }]]) {
      const removed = [];
      const S = { sb: { auth: { storageKey: 'sb-abc-auth-token', signOut: async () => answer } } };
      const store = { removeItem: async (k) => { removed.push(k); } };
      const run = new AsyncFunction('S', 'store', `
        const SB_URL = 'https://abc.supabase.co';
        const buildAuthStorage = () => store;
        const window = {};
        const console = { warn() {} };
        ${src}
        return signOutHere();`);
      const confirmed = await run(S, store);
      check(`${label}: the stored session is removed from this device`,
        removed.includes('sb-abc-auth-token'), JSON.stringify(removed));
      check(`${label}: says whether the server heard`, confirmed === (label === 'online'), String(confirmed));
    }
  }
}

// The Family tab's location line and the launch seed of this device's own
// inside-places, cut out of app.js (4.11.4). A last_place_id is one write
// that can be lost, and a member then read "At Home" while driving away;
// the same stale value, seeded at launch, reached the native geofence
// state and swallowed the next homecoming.
console.log('\napp: where a member is');
{
  const app = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8');
  const slack = Number((app.match(/const CHECKED_IN_SLACK_M = (\d+);/) || [])[1]);
  const nearMax = Number((app.match(/const NEAR_PLACE_MAX_M = (\d+);/) || [])[1]);
  const heads = ['function distanceM(lat1, lng1, lat2, lng2)', 'function formatCoords(lat, lng)',
    'function placeContaining(lat, lng)', 'function pickPlace(here, lat, lng)',
    'function nearestPlace(lat, lng)', 'function formatDistance(m)',
    'function checkedInPlace(m)', 'function whereIs(m)', 'async function loadPlaces()'];
  const srcs = heads.map(cutFromApp);
  if (srcs.some((s) => !s) || !slack || !nearMax) {
    check('location-line functions found in app.js', false, 'moved or renamed');
  } else {
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    const make = (S) => new AsyncFunction('S', `
      const CHECKED_IN_SLACK_M = ${slack}, NEAR_PLACE_MAX_M = ${nearMax};
      const renderPlaces = () => {};
      const renderMembers = () => { S.memberRenders = (S.memberRenders || 0) + 1; };
      const console = { warn() {} };
      ${srcs.join('\n')}
      return { whereIs, loadPlaces };`)(S);
    // Home at the origin, 100 m radius. 0.001° of latitude is ~111 m.
    const home = { id: 'h', name: 'Home', icon: '🏠', lat: 0, lng: 0, radius_m: 100 };
    const at = (m) => ({ id: 'me', last_place_id: 'h', ...m });
    const S = { places: [home], members: [], myId: 'me', insidePlaces: new Set() };
    const { whereIs } = await make(S);

    check('checked in and there: At Home', whereIs(at({ lat: 0, lng: 0 })) === 'At 🏠 Home');
    check('a fuzzy pin just outside the edge still reads At Home',
      whereIs(at({ lat: 0.002, lng: 0 })) === 'At 🏠 Home', whereIs(at({ lat: 0.002, lng: 0 })));
    const away = whereIs(at({ lat: 0.02, lng: 0 }));
    check('a stale last_place_id loses to a position clearly away (the 4.11.4 report)',
      away.endsWith(' from 🏠 Home') && !away.startsWith('At'), away);
    check('no check-in but inside: At Home', whereIs({ last_place_id: null, lat: 0, lng: 0 }) === 'At 🏠 Home');

    // The launch seed: a stale Home is not handed to the native side.
    const seed = async (me) => {
      const s = { places: [], members: [me], myId: 'me', insidePlaces: new Set(), keepId: 'k',
        sb: { from: () => ({ select: () => ({ eq: () => ({ order: async () => ({ data: [home], error: null }) }) }) }) } };
      await (await make(s)).loadPlaces();
      seed.renders = s.memberRenders || 0;
      return [...s.insidePlaces];
    };
    let r = await seed(at({ lat: 0, lng: 0 }));
    check('launch seeds the place the member is checked into', r.length === 1 && r[0] === 'h', JSON.stringify(r));
    // The cards were drawn before the places arrived and said coordinates
    // until something else redrew them (found in the 4.13.0 harness).
    check('loading the places redraws the family cards', seed.renders === 1, String(seed.renders));
    r = await seed(at({ lat: 0.05, lng: 0 }));
    check('launch does not seed one their position contradicts', r.length === 0, JSON.stringify(r));

    // Inside two places at once (4.12.1). It used to be whichever came first
    // in the list. The same rule as GeofenceReceiver.pickPlace (LastPlaceTest).
    // Home and a bigger school side by side, centres ~117 m apart, and a town
    // around both.
    const nextHome = { id: 'd', name: 'Home', icon: '🏠', lat: 0, lng: 0, radius_m: 100 };
    const school = { id: 'e', name: 'School', icon: '🏫', lat: 0.00105, lng: 0, radius_m: 130 };
    const town = { id: 'f', name: 'Town', icon: '🏙', lat: 0.0004, lng: 0, radius_m: 2000 };
    const S2 = { places: [town, school, nextHome], members: [], myId: 'me', insidePlaces: new Set() };
    const w2 = (await make(S2)).whereIs;
    const no = (lat) => w2({ last_place_id: null, lat, lng: 0 });
    check('in the shared strip, nearer the school: At School', no(0.00075) === 'At 🏫 School', no(0.00075));
    check('in the shared strip, nearer home: At Home', no(0.0004) === 'At 🏠 Home', no(0.0004));
    // The far edge of home, away from the school: 142 m from the town's
    // centre, so by share of radius the town is far nearer (0.07 against 0.98).
    check('at the edge of a home inside a town: At Home, not the town',
      no(-0.00088) === 'At 🏠 Home', no(-0.00088));
    check('in the town and nowhere else: At Town', no(-0.005) === 'At 🏙 Town', no(-0.005));
  }
}

// The web app's arrivals and departures, cut out of app.js (4.12.1). Every
// arrival waits ARRIVAL_DWELL_MS, so a drive through a place says nothing,
// and of places side by side that overlap, the one whose middle is nearer is
// where they are. Owner report 2026-11-02: a child's home and school 117 m
// apart, both at 100 m, and nine alerts at pickup of which two were true.
// GeofenceReceiver applies the same rules to Play Services' events
// (HeldArrivalTest); this is the same day from positions alone.
console.log('\napp: arrivals wait, and overlapping places are one at a time');
{
  const app = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8');
  const java = fs.readFileSync(path.join(REPO,
    'android/app/src/main/java/com/roamkeep/app/geofence/GeofenceReceiver.java'), 'utf8');
  const ms = (src, re) => { const m = src.match(re); return m ? Function('return ' + m[1].replace(/_/g, ''))() : NaN; };
  const dwell = ms(app, /const ARRIVAL_DWELL_MS = ([^;]+);/);
  const nativeDwell = ms(java, /static final long CONFIRM_DWELL_MS = ([^;]+);/);
  const minR = Number((app.match(/const PLACE_MIN_RADIUS_M = (\d+);/) || [])[1]);
  check('the web app waits as long as the phone does', dwell > 0 && dwell === nativeDwell,
    dwell + ' against ' + nativeDwell);
  const heads = ['function distanceM(lat1, lng1, lat2, lng2)', 'function pickPlace(here, lat, lng)',
    'function partiallyOverlap(a, b)', 'function arrivalSteps(places, inside, held, lat, lng, nowMs)',
    'function overlapNote(lat, lng, radius, selfId)'];
  const srcs = heads.map(cutFromApp);
  if (srcs.some((s) => !s) || !dwell || !minR) {
    check('arrival functions found in app.js', false, 'moved or renamed');
  } else {
    const S = { places: [] };
    const { arrivalSteps, overlapNote } = new Function('S', `
      const ARRIVAL_DWELL_MS = ${dwell}, PLACE_MIN_RADIUS_M = ${minR};
      ${srcs.join('\n')}
      return { arrivalSteps, overlapNote };`)(S);
    const M = 111_194.93;   // metres in a degree of latitude, near enough
    const pl = (id, northM, r) => ({ id, name: id, icon: '', lat: northM / M, lng: 0, radius_m: r });
    const home = pl('home', 0, 100), school = pl('school', 117, 100);
    const D = Date.UTC(2026, 10, 2);
    const at = (h, m, s = 0) => D + ((h * 60 + m) * 60 + s) * 1000;
    // Fixes every `step` ms, moving in a straight line from `from` to `to` m north.
    const go = (t0, t1, from, to, step) => {
      const pts = [];
      for (let t = t0; t <= t1; t += step) pts.push([t, from + (to - from) * (t - t0) / (t1 - t0)]);
      return pts;
    };
    const run = (places, seed, plan) => {
      let inside = new Set(seed), held = new Map();
      const out = [];
      for (const [t, n] of plan) {
        const s = arrivalSteps(places, inside, held, n / M, 0, t);
        inside = s.inside; held = s.held;
        for (const l of s.leave) out.push({ type: 'left', id: l.id, t: l.t });
        for (const a of s.arrive) out.push({ type: 'arrived', id: a.id, t: a.t });
      }
      return out;
    };
    const said = (out) => out.map((e) => e.type + ' ' + e.id).join(', ') || 'nothing';

    // A drive through a place 1 km up the road, at 15 m/s.
    const shop = pl('shop', 1000, 100);
    let out = run([shop], [], go(at(9, 0), at(9, 0, 20), 850, 1150, 2000));
    check('a drive through a place says nothing', out.length === 0, said(out));
    out = run([shop], [], [...go(at(9, 0), at(9, 0, 10), 850, 1000, 2000),
      ...go(at(9, 0, 12), at(9, 2, 10), 1000, 1000.1, 10000), ...go(at(9, 2, 12), at(9, 2, 22), 1000, 1150, 2000)]);
    check('a two-minute stop says nothing either', out.length === 0, said(out));
    out = run([shop], [], [...go(at(9, 0), at(9, 0, 10), 850, 1000, 2000),
      ...go(at(9, 0, 12), at(9, 10), 1000, 1000.1, 10000), ...go(at(9, 10, 2), at(9, 10, 12), 1000, 1150, 2000)]);
    check('a stay is announced, then its departure', said(out) === 'arrived shop, left shop', said(out));
    const enter = out[0] && out[0].t;
    check('the arrival keeps the time they got there', enter > at(9, 0) && enter < at(9, 0, 12),
      new Date(enter).toISOString());
    const announcedAt = (() => {
      let inside = new Set(), held = new Map();
      for (const [t, n] of go(at(9, 0, 12), at(9, 10), 1000, 1000.1, 10000)) {
        const s = arrivalSteps([shop], inside, held, n / M, 0, t);
        inside = s.inside; held = s.held;
        if (s.arrive.length) return t;
      }
      return null;
    })();
    check('...and is announced once it has lasted the dwell', announcedAt === at(9, 0, 12) + dwell,
      announcedAt && new Date(announcedAt).toISOString());

    // Monday, the child's day. Home at 0 m, school at 117 m, both 100 m:
    // home's edge runs through the school yard (100 m), the school's edge
    // passes 17 m from home, and the middles are equal 58.5 m out.
    const day = [
      ...go(at(7, 50), at(8, 0), 0, 0, 30000),        // at home, as the app last said
      ...go(at(8, 0, 15), at(8, 2), 0, 150, 15000),   // the walk in
      ...go(at(8, 2, 30), at(15, 0), 150, 150, 600000),
    ];
    // Pickup: back and forth across home's edge in the yard for seven minutes.
    for (let i = 0; i < 7; i++) day.push(...go(at(15, i), at(15, i, 30), i % 2 ? 105 : 90, i % 2 ? 90 : 105, 15000));
    day.push(...go(at(15, 7, 30), at(15, 9), 105, 105, 30000));
    day.push(...go(at(15, 9, 15), at(15, 15), 105, 0, 15000));   // the walk home
    day.push(...go(at(15, 15, 30), at(15, 40), 0, 0, 30000));
    out = run([home, school], ['home'], day);
    check('the school day is four alerts: left home, arrived school, left school, arrived home',
      said(out) === 'left home, arrived school, left school, arrived home', said(out));
    check('nothing at all at pickup, across home\'s edge in the yard',
      !out.some((e) => e.t >= at(15, 0) && e.t < at(15, 9)), said(out.filter((e) => e.t >= at(15, 0))));
    const backHome = out.find((e) => e.type === 'arrived' && e.id === 'home');
    check('home is arrived at where its middle became the nearer, not at its edge',
      backHome && backHome.t > at(15, 11) && backHome.t < at(15, 12, 30),
      backHome && new Date(backHome.t).toISOString());

    // Lingering in the shared ground nearer the school: a hand-over, home's
    // departure a millisecond before the school's arrival.
    out = run([home, school], ['home'], [...go(at(8, 0), at(8, 1), 0, 90, 15000),
      ...go(at(8, 1, 15), at(8, 10), 90, 90, 15000)]);
    check('a hand-over: left home, then arrived school', said(out) === 'left home, arrived school', said(out));
    check('...the departure just before the arrival', out.length === 2 && out[0].t === out[1].t - 1);
    out = run([home, school], ['home'], [...go(at(8, 0), at(8, 1), 0, 90, 15000),
      ...go(at(8, 1, 15), at(8, 10), 90, 90, 15000), ...go(at(8, 10, 15), at(8, 11), 90, 160, 15000),
      ...go(at(8, 11, 15), at(8, 20), 160, 160, 60000)]);
    check('a place handed over says nothing when they leave its circle', said(out) === 'left home, arrived school', said(out));

    // Nesting is not rivalry: leaving a home inside a town is not arriving in the town.
    const town = pl('town', 300, 2000);
    out = run([home, town], ['home', 'town'], [...go(at(9, 0), at(9, 5), 0, 500, 15000),
      ...go(at(9, 5, 15), at(9, 20), 500, 500, 60000)]);
    check('leaving a home inside a town is only leaving home', said(out) === 'left home', said(out));

    // The editor's note.
    S.places = [home];
    check('the editor warns about a place side by side', overlapNote(school.lat, 0, 100, 'school').startsWith('Overlaps '));
    check('...and gives no radius when even the minimum overlaps', !/A radius of/.test(overlapNote(school.lat, 0, 100, 'school')));
    check('...and gives one when the slider can keep them apart',
      /A radius of 200m or less/.test(overlapNote(302 / M, 0, 210, 'x')), overlapNote(302 / M, 0, 210, 'x'));
    S.places = [town];
    check('...but not about a home inside its town', overlapNote(0, 0, 100, 'home') === '');
  }
}

// The Places tab's "who notifies me here" line, cut out of app.js (4.11.5).
// It was drawn by loadPlaces, before the mutes had loaded, and never again
// for a member change. Owner report 2026-10-19: a muted member was removed
// and rejoined under the same name, and the row went on saying "🔕 Not
// person1" while the sheet showed the new person1 ON.
console.log('\napp: the place rows follow the mutes and the family');
{
  const app = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8');
  const lines = [app.match(/const prefKey = [^;]*;/), app.match(/const isMuted = [^;]*;/)].map((m) => m && m[0]);
  const srcs = ['function myMember()', 'async function loadNotifyPrefs()', 'function placesMemberSig()',
    'function renderPlacesIfMembersChanged()', 'function renderPlaces()',
    'function placeNotifySummary(p, others, mutedHere)'].map(cutFromApp);
  if (srcs.some((s) => !s) || lines.some((s) => !s)) {
    check('place-row functions found in app.js', false, 'moved or renamed');
  } else {
    const t = (S) => new Function('S', `
      const notes = [];
      let renders = 0, sheets = 0;
      const $ = () => ({ appendChild() {} });
      const clear = () => { renders++; };
      const el = (tag, attrs) => { if (attrs && attrs.class === 'pl-note') notes.push(attrs.text); return {}; };
      const iconSvg = () => '';
      const renderPlaceNotifySheet = () => { sheets++; };
      const console = { warn() {} };
      ${lines.join('\n')}
      ${srcs.join('\n')}
      return { loadNotifyPrefs, renderPlaces, memberRender: renderPlacesIfMembersChanged,
        renders: () => renders, sheets: () => sheets, note: () => notes[notes.length - 1] };`)(S);
    const prefsRead = (answer) => ({ from: () => ({ select: () => ({ eq: async () => answer }) }) });
    const member = (id, name, extra) => ({ id, name, notify_on_checkin: true, ...extra });
    const S = {
      myId: 'me', places: [{ id: 'h', name: 'Home', icon: '🏠', radius_m: 100 }], insidePlaces: new Set(),
      members: [member('me', 'Owner'), member('p1', 'person1'), member('max', 'Max')],
      notifyPrefs: new Set(), sb: prefsRead({ data: [{ subject_member_id: 'p1', place_id: 'h' }], error: null }),
    };
    const rows = t(S);

    // Launch order: members, then places, then the mutes.
    rows.memberRender();
    check('nothing is drawn from a place list not read yet', rows.renders() === 0, String(rows.renders()));
    S._placesLoaded = true;
    rows.renderPlaces();
    await rows.loadNotifyPrefs();
    check('the mutes loading redraw the row', rows.note() === '🔕 Not person1', rows.note());
    let n = rows.renders();
    S.sb = prefsRead({ data: null, error: { message: 'offline' } });
    await rows.loadNotifyPrefs();
    check('a failed read keeps the mutes and redraws nothing',
      rows.renders() === n && S.notifyPrefs.has('p1|h'), String(rows.renders() - n));

    S.members = S.members.map((m) => (m.id === 'max' ? { ...m, lat: 1, lng: 2, battery: 50 } : m));
    rows.memberRender();
    check('a pin update does not rebuild the rows', rows.renders() === n, String(rows.renders() - n));

    // Removed: the server drops their mutes by cascade, and this phone may
    // still hold the key (the realtime DELETE carries only the row id).
    S.members = S.members.filter((m) => m.id !== 'p1');
    rows.memberRender();
    check('a removed member leaves the row', rows.note() === '🔔 Everyone', rows.note());
    S.members.push(member('p1-new', 'person1'));
    rows.memberRender();
    check('the same name rejoining is a new member, not muted', rows.note() === '🔔 Everyone', rows.note());

    S.notifyPrefs.add('p1-new|h');
    rows.renderPlaces();
    S.members = S.members.map((m) => (m.id === 'p1-new' ? { ...m, name: 'Pat' } : m));
    rows.memberRender();
    check('a rename redraws the row', rows.note() === '🔕 Not Pat', rows.note());
    S.members = S.members.map((m) => (m.id === 'me' ? { ...m, notify_on_checkin: false } : m));
    rows.memberRender();
    check('my own notifications off redraws the row', rows.note() === '🔕 All notifications are off', rows.note());

    S.placeNotifyFor = 'h';
    const sheets = rows.sheets();
    S.members.push(member('nan', 'Nan'));
    rows.memberRender();
    check('an open place sheet is redrawn with the family', rows.sheets() === sheets + 1, String(rows.sheets() - sheets));
  }
}

// The location service's own starts and stops (4.11.5). A stop that lands
// while another startForegroundService() is still pending kills the app
// (ForegroundServiceDidNotStartInTimeException), and the race lives in
// Android's ActivityManager, where no JVM test can reach it. Device log
// 2026-10-21: the first tap of Allow on Location fired two starts 25 ms
// apart, the first stopped the service (notifications not allowed yet), and
// the second crashed the app. So this reads the real source for the shape
// that caused it.
console.log('\nnative: the location service never stops under a pending start');
{
  const java = fs.readFileSync(path.join(REPO,
    'android/app/src/main/java/com/roamkeep/app/geofence/LocationForegroundService.java'), 'utf8');
  const body = (head) => {
    const at = java.indexOf(head);
    if (at < 0) return null;
    let depth = 0, i = java.indexOf('{', at);
    for (; i < java.length; i++) {
      if (java[i] === '{') depth++;
      else if (java[i] === '}' && --depth === 0) break;
    }
    // Code only: a comment may name what the code must not do.
    return java.slice(at, i + 1).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  };
  const start = body('public static void start(Context ctx, String why)');
  const onStart = body('public int onStartCommand(Intent intent, int flags, int startId)');
  if (!start || !onStart) {
    check('LocationForegroundService.start and onStartCommand found', false, 'moved or renamed');
  } else {
    const gate = start.indexOf('canDisclose(');
    check('start() asks canDisclose before startForegroundService',
      gate >= 0 && gate < start.indexOf('startForegroundService('));
    const stops = onStart.match(/\bstopSelf\([^)]*\)/g) || [];
    check('onStartCommand stops only with stopSelf(startId)',
      stops.length > 0 && stops.every((s) => s === 'stopSelf(startId)'), JSON.stringify(stops));
    const hard = onStart.match(/\b(stopService|stopForDisclosure|stop)\(/g) || [];
    check('onStartCommand never calls stopService, directly or through stop()', hard.length === 0, JSON.stringify(hard));
  }

  // 4.13.0: activity recognition can start the service from a broadcast,
  // with the app closed. That is a recording path, so it must go through
  // start() and its notification gate, and respect a pause and a server
  // that has stopped accepting this member, as BootReceiver does.
  const signal = body('static void onActivitySignal(Context ctx, int source, String what)');
  const recv = fs.readFileSync(path.join(REPO,
    'android/app/src/main/java/com/roamkeep/app/geofence/MotionSignalReceiver.java'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  if (!signal) {
    check('LocationForegroundService.onActivitySignal found', false, 'moved or renamed');
  } else {
    check('the activity signal starts the service only through start()',
      /\bstart\(ctx,/.test(signal) && !/startForegroundService|startService/.test(signal + recv));
    check('the activity signal respects a pause and a rejected member',
      /isPaused\(\)/.test(signal) && /isServerRejected\(\)/.test(signal)
      && signal.indexOf('isPaused()') < signal.indexOf('start(ctx,'));
    const stopBody = body('public static void stop(Context ctx)');
    check('every deliberate stop withdraws the activity signal',
      !!stopBody && /MotionSignalReceiver\.unregister\(/.test(stopBody));
  }
}

// Every departure waits (4.13.1). Play Services sent EXIT Home on the first
// location after deep Doze and ENTER Home seconds later, and the family got
// "left Home" and "arrived Home" for someone asleep. DepartureWaitTest pins
// the rules; the wiring between them needs PrefsStore, so this reads the
// real source for its shape: nothing announces a departure on receipt, the
// timer runs outside the broadcast, a batch is the backstop and never judges
// a waiting departure by fixes, and nothing is said while sharing is off.
console.log('\nnative: every departure waits for Play Services to take it back');
{
  const java = fs.readFileSync(path.join(REPO,
    'android/app/src/main/java/com/roamkeep/app/geofence/GeofenceReceiver.java'), 'utf8');
  const body = (head) => {
    const at = java.indexOf(head);
    if (at < 0) return null;
    let depth = 0, i = java.indexOf('{', at);
    for (; i < java.length; i++) {
      if (java[i] === '{') depth++;
      else if (java[i] === '}' && --depth === 0) break;
    }
    return java.slice(at, i + 1).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  };
  const recv = body('public void onReceive(Context context, Intent intent)');
  const handle = body('private long handleTransitions(');
  const confirm = body('static void confirmHeldExits(');
  const settle = body('static void settleDueDepartures(');
  const timer = body('static void settleWhenDue(Context ctx, long dueMs)');
  if (!recv || !handle || !confirm || !settle || !timer) {
    check('GeofenceReceiver departure-wait methods found', false, 'moved or renamed');
  } else {
    check('an EXIT starts a wait and announces nothing on receipt',
      /holdDepartureIfInside\(/.test(handle) && !/settleDeparture\(|claimExitPlace\(|announceLeft\(/.test(handle));
    check('the wait runs after the broadcast has finished',
      recv.indexOf('pr.finish()') >= 0 && recv.indexOf('settleWhenDue(') > recv.indexOf('pr.finish()'));
    check('a breadcrumb batch settles waits that are over, and never judges one by fixes',
      /settleDueDepartures\(/.test(confirm)
      && confirm.indexOf('h.waiting()') >= 0 && confirm.indexOf('h.waiting()') < confirm.indexOf('judgeHeldExit('));
    const order = ['waitOver(', 'claimHeldExit(', 'claimExitPlace(', 'settleDeparture('].map((s) => settle.indexOf(s));
    check('a wait is claimed, then state flipped, then announced',
      order.every((n, k) => n >= 0 && (k === 0 || n > order[k - 1])), JSON.stringify(order));
    const said = timer.indexOf('settleDueDepartures(');
    check('nothing is announced at the end of a wait while sharing is off',
      ['isPaused()', 'isServerRejected()', 'canDisclose('].every((s) => {
        const n = timer.indexOf(s);
        return n >= 0 && n < said;
      }));
  }
}

// A declined permission leaves a working app (4.13.2). A tester's phone with
// location declined met the setup sheet at every launch and a prompt or a red
// toast at every return, and its location service was started, and refused,
// at every boot and update. So: nothing asks but a tap in the setup sheet,
// the sheet opens by itself only for something newly missing, nothing starts
// without location, and the family's "not sharing" notices are spelled the
// same on both sides. The real code, cut out of the source.
console.log('\napp: a declined permission leaves a working app');
{
  const app = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const java = fs.readFileSync(path.join(REPO,
    'android/app/src/main/java/com/roamkeep/app/geofence/LocationForegroundService.java'), 'utf8')
    .replace(/\r\n/g, '\n');
  const bodyIn = (src, head) => {
    const at = src.indexOf(head);
    if (at < 0) return null;
    let depth = 0, i = src.indexOf('{', at);
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) break;
    }
    return src.slice(at, i + 1);
  };
  const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  // Every request sits in one of the setup sheet's own functions.
  const appCode = code(app);
  const sheetOnly = new Set(['requestLocationPermission', 'initPushNotifications',
    'setupFixBackground', 'setupFixActivity']);
  const strays = [];
  for (const m of appCode.matchAll(/\.(requestPermissions|requestLocation|requestBackgroundLocation|requestActivityRecognition)\(/g)) {
    const fn = [...appCode.slice(0, m.index).matchAll(/function\s+(\w+)\s*\(/g)].pop();
    if (!fn || !sheetOnly.has(fn[1])) strays.push((fn ? fn[1] : '?') + ' asks ' + m[1]);
  }
  check('only the setup sheet asks for a permission', strays.length === 0, strays.join(', '));
  check('launch registers for push without asking',
    /fromSetupSheet\s*\?\s*await Push\.requestPermissions\(\)/.test(appCode));
  const setupFns = code(['setupFixLocation', 'setupFixNotifications']
    .map((n) => bodyIn(app, `async function ${n}()`) || '').join('\n'));
  check('the sheet\'s Location and Notifications rows are what ask',
    /requestLocationPermission\(\)/.test(setupFns) && /initPushNotifications\(true\)/.test(setupFns));
  const startGPS = bodyIn(appCode, 'async function startGPS()') || '';
  const resume = bodyIn(appCode, 'async function _onResumeImpl()') || '';
  const before = (src, a, b) => src.indexOf(a) >= 0 && src.indexOf(a) < src.indexOf(b);
  check('startGPS checks for location before the watch, which would ask by itself',
    before(startGPS, 'haveLocation()', 'Geo.watchPosition('));
  check('resume checks for location before a fix, which would ask by itself',
    before(resume, 'haveLocation()', 'getCurrentPosition('));

  // The sheet opens by itself only for something newly missing.
  const newly = bodyIn(app, 'async function setupNewlyMissing(st)');
  const forget = bodyIn(app, 'async function forgetGranted(st)');
  if (!newly || !forget) {
    check('setupNewlyMissing and forgetGranted found in app.js', false, 'moved or renamed');
  } else {
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    const store = {};
    const make = (call) => new AsyncFunction('st', 'store', `
      const SETUP_SEEN_KEY = 'rk_setup_seen';
      const SETUP_ITEMS = [
        { key: 'fineLocation', required: true }, { key: 'backgroundLocation', required: true },
        { key: 'ignoringBatteryOptimizations', required: false }, { key: 'notifications', required: true }];
      const prefGet = async (k) => (k in store ? store[k] : null);
      const prefSet = async (k, v) => { store[k] = v; };
      ${newly}
      ${forget}
      return ${call}(st);`);
    const run = make('setupNewlyMissing');
    const seenNow = make('forgetGranted');
    const st = (fine, bg, notif, battery = false) =>
      ({ fineLocation: fine, backgroundLocation: bg, notifications: notif, ignoringBatteryOptimizations: battery });
    const steps = [
      ['first launch, nothing allowed yet: opens', st(false, false, false), true],
      ['location declined, notifications allowed: does not open again', st(false, false, true), false],
      ['the same next time: does not open', st(false, false, true), false],
      ['everything allowed: does not open', st(true, true, true), false],
      ['location revoked later: opens for it', st(false, true, true), true],
      ['still revoked: does not open again', st(false, true, true), false],
      ['an optional row alone never opens it', st(true, true, true, false), false]
    ];
    for (const [label, s, want] of steps) {
      const got = await run(s, store);
      check(label, got === want, `got ${got}, stored ${JSON.stringify(store.rk_setup_seen)}`);
    }
    const fresh = {};
    check('first launch with everything allowed: does not open', (await run(st(true, true, true), fresh)) === false);
    // Granted during a session and revoked before the next launch: new again.
    const s2 = {};
    await run(st(false, false, true), s2);
    await seenNow(st(true, false, true), s2);
    check('location granted in a session, revoked by the next launch: opens',
      (await run(st(false, false, true), s2)) === true, JSON.stringify(s2));
    check('still missing after that: does not open again', (await run(st(false, false, true), s2)) === false);
  }

  // The banner says what is off, and a tap goes to the fix.
  const banner = bodyIn(app, 'function renderSetupBanner(st)');
  if (!banner) {
    check('renderSetupBanner found in app.js', false, 'moved or renamed');
  } else {
    const b = { textContent: '', dataset: {}, style: {}, classes: new Set(),
      classList: { toggle(c, on) { on ? b.classes.add(c) : b.classes.delete(c); } } };
    const render = new Function('$', `${banner}\nreturn renderSetupBanner;`)(() => b);
    const show = (s) => { render(s); return { text: b.textContent, action: b.dataset.action, soft: b.classes.has('soft'), shown: b.style.display !== 'none' }; };
    let r = show({ fineLocation: false, approximateLocation: false, notifications: true, backgroundLocation: false });
    check('location off: says so, a tap opens the sheet', r.shown && /location is off/.test(r.text) && r.action === 'open-setup' && !r.soft, JSON.stringify(r));
    r = show({ fineLocation: false, approximateLocation: true, notifications: true, backgroundLocation: false });
    check('approximate only: says so', r.shown && /approximate/.test(r.text), JSON.stringify(r));
    r = show({ fineLocation: true, notifications: false, backgroundLocation: true });
    check('notifications off: a tap asks for them', r.shown && r.action === 'setup-fix-notifications', JSON.stringify(r));
    r = show({ fineLocation: true, notifications: true, backgroundLocation: false });
    check('while using only: a plain line, not an alarm', r.shown && r.soft && /only work while/.test(r.text), JSON.stringify(r));
    r = show({ fineLocation: true, notifications: true, backgroundLocation: true });
    check('everything on: no banner', !r.shown, JSON.stringify(r));
  }

  // The family's notices, and the native gates.
  const said = (src, name) => (src.match(new RegExp(name + "\\s*=\\s*['\"]([^'\"]+)['\"]")) || [])[1];
  for (const name of ['STATUS_LOCATION_OFF', 'STATUS_NOTIFICATIONS_OFF']) {
    check(`${name} is the same in app.js and the native side`,
      !!said(app, name) && said(app, name) === said(java, name), `${said(app, name)} / ${said(java, name)}`);
  }
  const start = code(bodyIn(java, 'public static void start(Context ctx, String why)') || '');
  const onStart = code(bodyIn(java, 'public int onStartCommand(Intent intent, int flags, int startId)') || '');
  check('start() asks for location before the notification, and both before starting',
    before(start, 'canLocate(', 'canDisclose(') && before(start, 'canDisclose(', 'startForegroundService('));
  check('onStartCommand asks why it cannot share before judging the promotion',
    before(onStart, 'stopNotice(', 'if (!promoted)'));
}

console.log('\nandroid: no hardware requirement narrows who can install');
// 4.13.2. Google's code scanner, which reads an invite QR, locks one of its
// screens to portrait, and Android then counts a portrait screen as required
// hardware: Play hid the app from devices without one. The release build
// also checks the built APK, where a library's own manifest shows up.
{
  const manifest = fs.readFileSync(path.join(REPO, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
  check('the manifest marks a portrait screen as optional',
    /<uses-feature\s+android:name="android\.hardware\.screen\.portrait"\s+android:required="false"\s*\/>/.test(manifest));
}

console.log('\napp: the policy dates it shows are the published ones');
// The consent sheet and Settings say when the Terms of Use and the Privacy
// Policy were last updated, and every acceptance records both dates. They
// come from TERMS_DATE and PRIVACY_DATE, and until this check only a comment
// tied those to the pages: the privacy page moved to 11, 12 and then 19
// November while 4.13.0 to 4.13.2 went on saying 17 October. A page's date
// now changes in app.js in the same commit, or this fails, and the release
// build runs it, so no release can ship the drift again.
{
  const app = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  const constant = (name) => (app.match(new RegExp(`const ${name} = '([^']*)'`)) || [])[1];
  const pageDates = (rel) => [...fs.readFileSync(path.join(REPO, rel), 'utf8')
    .matchAll(/last updated\s+(\d{1,2} [A-Z][a-z]+ \d{4})/gi)].map((m) => m[1]);
  for (const [name, rel] of [['TERMS_DATE', 'landing/terms/index.html'],
                             ['PRIVACY_DATE', 'landing/privacy/index.html']]) {
    const dates = pageDates(rel);
    check(`${rel} states one "last updated" date`, dates.length === 1, `(found: ${dates.join(', ') || 'none'})`);
    check(`app.js ${name} is ${rel}'s date`, constant(name) === dates[0],
      `(app.js says ${constant(name)}, the page says ${dates[0]})`);
  }
  // Both screens fill these from the constants as they open, so a date
  // written into the markup is a second copy that can only go stale (all
  // four said 9 October). Left empty, the constants are the one copy.
  for (const id of ['terms-date', 'privacy-date', 'set-terms-date', 'set-privacy-date']) {
    check(`index.html leaves #${id} for the app to fill`, html.includes(`<span id="${id}"></span>`));
  }
}

console.log('\nwizard: every source file parses');

// security.txt (RFC 9116), published on both sites from one file. Its Expires
// date is the trap: a lapsed file tells a researcher the contact may be dead,
// and nothing else would notice. So this starts failing a month before it
// lapses, which is the reminder to renew it (and to keep it under a year,
// as the RFC asks).
{
  const file = path.join(REPO, 'site', '.well-known', 'security.txt');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const field = (name) => lines.filter((l) => l.toLowerCase().startsWith(name.toLowerCase() + ':'))
    .map((l) => l.slice(name.length + 1).trim());
  check('security.txt: every line is a field (no comments: published files carry none)',
    lines.length > 0 && lines.every((l) => /^[A-Za-z-]+: \S/.test(l)), lines.find((l) => !/^[A-Za-z-]+: \S/.test(l)) || 'empty');
  check('security.txt: contacts are the security address and private reporting',
    field('Contact').includes('mailto:security@roamkeep.app')
      && field('Contact').includes('https://github.com/roamkeep/roamkeep/security/advisories/new'),
    field('Contact').join(', '));
  check('security.txt: both sites are Canonical',
    ['https://roamkeep.app/.well-known/security.txt', 'https://get.roamkeep.app/.well-known/security.txt']
      .every((u) => field('Canonical').includes(u)), field('Canonical').join(', '));
  check('security.txt: one Expires, and a Policy', field('Expires').length === 1 && field('Policy').length === 1);
  const days = (Date.parse(field('Expires')[0]) - Date.now()) / 864e5;
  check('security.txt: Expires is between 30 and 366 days away (renew it when this fails)',
    days > 30 && days <= 366, Number.isFinite(days) ? `${Math.round(days)} days` : 'unreadable date');
}

// The smallest place, cut out of app.js (4.12.0). New places start at
// 100 m, and an older, smaller one becomes 100 m when it is next saved, even
// for a rename; the editor says so before Save.
console.log('\napp: places are saved at 100 m or more');
{
  const app = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8');
  const min = (app.match(/const PLACE_MIN_RADIUS_M = \d+;/) || [])[0];
  const srcs = ['async function addPlace(fields)', 'async function updatePlace(id, fields)'].map(cutFromApp);
  if (!min || srcs.some((s) => !s)) {
    check('place save functions found in app.js', false, 'moved or renamed');
  } else {
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    const sent = [];
    const S = { keepId: 'k', user: { id: 'u' }, sb: { from: () => ({
      insert: async (row) => { sent.push(row.radius_m); return { error: null }; },
      update: (patch) => ({ eq: async () => { sent.push(patch.radius_m); return { error: null }; } }),
    }) } };
    const { addPlace, updatePlace } = await new AsyncFunction('S', `
      const toast = () => {}, mapRpcError = (e) => e.message;
      ${min}
      ${srcs.join('\n')}
      return { addPlace, updatePlace };`)(S);
    await addPlace({ name: 'Gate', radius_m: 25, lat: 0, lng: 0 });
    check('a new place asked for at 25 m is saved at 100 m', sent.pop() === 100);
    await updatePlace('p', { name: 'Corner shop renamed', radius_m: 50 });
    check('an older 50 m place saved again becomes 100 m', sent.pop() === 100);
    await updatePlace('p', { name: 'School', radius_m: 150 });
    check('a bigger place keeps its size', sent.pop() === 150);
  }
}

// Trips, cut out of app.js (4.12.0). A drive that ended in a walk was one
// "Drive" in History (owner report 2026-11-01); the walk at either end of a
// drive is now a trip of its own, and nothing else is split or hidden.
console.log('\napp: a drive and a walk are two trips');
{
  const app = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8');
  const names = ['TRIP_GAP_MS', 'TRIP_MIN_M', 'MAX_LEG_SPEED_MS', 'MIN_LEG_DT_S', 'SPEED_CORROB_MULT',
    'DRIVE_AVG_MS', 'DRIVE_MAX_MS', 'RIDE_AVG_MS', 'WALK_MAX_MS', 'WALK_LEG_MIN_MS'];
  const consts = names.map((n) => (app.match(new RegExp('const ' + n + ' += [^;]+;')) || [])[0]);
  const srcs = ['function distanceM(lat1, lng1, lat2, lng2)', 'function segmentTrips(pts)',
    'function isRealTrip(t)', 'function legSpeeds(trip)', 'function trustedSpeed(trip, i, legMs, legOk)',
    'function tripStats(trip)', 'function splitWalkLegs(trip)', 'function tripsFrom(pts, stops)',
    'function splitAtStops(trip, stops)'].map(cutFromApp);
  const memo = (app.match(/const _tripsMemo = [^;]+;/) || [])[0];
  if (srcs.some((s) => !s) || consts.some((s) => !s) || !memo) {
    check('trip functions found in app.js', false, 'moved or renamed');
  } else {
    const tripsFrom = new Function(`
      const placesSignature = () => '';
      ${consts.join('\n')}
      ${memo}
      ${srcs.join('\n')}
      return tripsFrom;`)();
    // A route north from the equator: each stretch is [seconds, m/s, a point
    // every N seconds], and a point carries its speed unless noSpeed.
    const route = (stretches, noSpeed) => {
      const pts = [];
      let t = Date.UTC(2026, 10, 1, 9), lat = 0;
      const push = (sp) => pts.push({ lat, lng: 0, recorded_at: new Date(t).toISOString(),
        speed: noSpeed ? null : sp });
      push(stretches[0][1]);
      for (const [secs, mps, every] of stretches) {
        for (let s = every; s <= secs; s += every) {
          t += every * 1000; lat += (mps * every) / 111195; push(mps);
        }
      }
      return pts;
    };
    const DRIVE = [600, 14, 5], PARK = [20, 3, 5], WALK = [360, 1.3, 15];
    const modes = (trips) => trips.map((x) => x.mode).join('+');
    const total = (trips) => trips.reduce((a, x) => a + x.distM, 0);

    const out = tripsFrom(route([DRIVE, PARK, WALK]));
    check('a drive that ends in a walk is a drive and a walk', modes(out) === 'drive+walk', modes(out));
    check('the drive keeps its top speed', out[0].maxSp === 14, String(out[0].maxSp));
    check('the two join at one point, so no distance is lost', out.length === 2
      && out[0].pts[out[0].pts.length - 1] === out[1].pts[0]
      && Math.abs(total(out) - (600 * 14 + 20 * 3 + 360 * 1.3)) < 1, String(total(out)));

    let trips = tripsFrom(route([[240, 1.4, 15], [20, 3, 5], DRIVE, PARK, WALK]));
    check('a walk, a drive and a walk are three trips', modes(trips) === 'walk+drive+walk', modes(trips));

    trips = tripsFrom(route([DRIVE, [240, 1, 10], DRIVE]));
    check('a crawl in the middle of a drive stays part of it', modes(trips) === 'drive', modes(trips));

    // 145 m: far enough to be a trip, too short in time to be a walk.
    trips = tripsFrom(route([DRIVE, PARK, [100, 1.45, 10]]));
    check('under two minutes on foot is getting out of the car, not a walk',
      modes(trips) === 'drive', modes(trips));

    trips = tripsFrom(route([DRIVE, PARK, WALK], true));
    check('it splits from the path alone when no point carries a speed',
      modes(trips) === 'drive+walk', modes(trips));

    trips = tripsFrom(route([[1200, 1.3, 15]]));
    check('a walk on its own is one walk', modes(trips) === 'walk', modes(trips));

    trips = tripsFrom(route([[600, 5, 5], WALK]));
    check('a ride that ends in a walk is not split (their speeds overlap)', modes(trips) === 'ride', modes(trips));

    // Tapping a trip in History draws it on its own, through tripsFrom again.
    const legs = tripsFrom(route([DRIVE, PARK, WALK]));
    check('a drive or walk drawn on its own stays one trip', legs.length === 2
      && legs.every((x) => tripsFrom(x.pts.slice()).length === 1));

    // A school drop-off (4.12.1): drive, five minutes at a saved place where
    // nothing is written, drive on. That is shorter than TRIP_GAP_MS, so it
    // was one drive, and History listed the stay after the drive it fell in.
    const at = (p) => new Date(p.recorded_at).getTime();
    const leg1 = route([DRIVE]);
    const t1 = at(leg1[leg1.length - 1]), t2 = t1 + 5 * 60 * 1000;
    const leg2 = route([DRIVE]).map((p) => ({ ...p, lat: p.lat + leg1[leg1.length - 1].lat + 0.001,
      recorded_at: new Date(at(p) - at(leg1[0]) + t2).toISOString() }));
    const drop = leg1.concat(leg2);
    const stay = { startMs: t1 + 20e3, endMs: t2 - 20e3 };
    check('without its stay, a drop-off is one drive', tripsFrom(drop).length === 1);
    const cut = tripsFrom(drop, [stay]);
    check('the stay at a saved place cuts the drive in two', modes(cut) === 'drive+drive', modes(cut));
    check('every point is in one of the two', cut.length === 2
      && cut[0].pts.length + cut[1].pts.length === drop.length);
    check('the first ends before the stay and the second starts after it', cut.length === 2
      && cut[0].endMs <= stay.startMs && cut[1].startMs >= stay.endMs);
    check('a stop the trip only starts in cuts nothing (a late departure)',
      tripsFrom(drop.slice(), [{ startMs: at(drop[0]) - 60e3, endMs: at(drop[0]) + 60e3 }]).length === 1);
    check('a stop that would leave a side too short to be a trip cuts nothing',
      tripsFrom(drop.slice(), [{ startMs: at(drop[0]) + 3e3, endMs: at(drop[0]) + 8e3 }]).length === 1);
    check('each half drawn on its own stays one trip',
      cut.every((x) => tripsFrom(x.pts.slice()).length === 1));
    check('the same points asked again without stops are not served the cut answer',
      tripsFrom(drop, [stay]).length === 2 && tripsFrom(drop).length === 1);
  }
}

// What someone is doing now (4.13.0): the badge on their pin and the first
// line of their card, from their breadcrumbs through History's own tripsFrom.
// Cut out of app.js and run, with readMotion driven against a stub client.
console.log('\napp: driving, riding or walking now');
{
  const app = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8');
  const names = ['TRIP_GAP_MS', 'TRIP_MIN_M', 'MAX_LEG_SPEED_MS', 'MIN_LEG_DT_S', 'SPEED_CORROB_MULT',
    'DRIVE_AVG_MS', 'DRIVE_MAX_MS', 'RIDE_AVG_MS', 'WALK_MAX_MS', 'WALK_LEG_MIN_MS',
    'MOTION_FRESH_MS', 'MOTION_WINDOW_MS', 'MOTION_READ_ROWS', 'MOTION_WALK_AFTER_DRIVE_MS'];
  const consts = names.map((n) => (app.match(new RegExp('const ' + n + ' += [^;]+;')) || [])[0]);
  const srcs = ['function distanceM(lat1, lng1, lat2, lng2)', 'function segmentTrips(pts)',
    'function isRealTrip(t)', 'function legSpeeds(trip)', 'function trustedSpeed(trip, i, legMs, legOk)',
    'function tripStats(trip)', 'function splitWalkLegs(trip)', 'function tripsFrom(pts, stops)',
    'function splitAtStops(trip, stops)', 'function motionFrom(pts, pin, nowMs)',
    'function motionSlot(id)', 'function addMotionPoints(id, rows)',
    'async function readMotion(ids)'].map(cutFromApp);
  const memo = (app.match(/const _tripsMemo = [^;]+;/) || [])[0];
  if (srcs.some((s) => !s) || consts.some((s) => !s) || !memo) {
    check('live-activity functions found in app.js', false, 'moved or renamed');
  } else {
    // `answer(query)` is what the stub server says to a read.
    const make = (answer) => new Function('answer', `
      const S = { sb: null, keepId: 'k1', members: [] };
      const isPausedRow = (m) => !!m.paused;
      const placesSignature = () => '';
      let changed = 0;
      const motionChanged = () => { changed++; };
      ${consts.join('\n')}
      ${memo}
      const _motion = new Map();
      ${srcs.join('\n')}
      const reads = [];
      S.sb = { from(table) {
        const q = { table, eq: [] };
        reads.push(q);
        const chain = {
          select(c) { q.select = c; return chain; },
          eq(k, v) { q.eq.push([k, v]); return chain; },
          or(s) { q.or = s; return chain; },
          order(c, o) { q.order = [c, o]; return chain; },
          limit(n) { q.limit = n; return Promise.resolve(answer(q)); },
        };
        return chain;
      } };
      return { S, readMotion, motionFrom, tripsFrom, slot: (id) => _motion.get(id), reads, changed: () => changed };
    `)(answer);
    const { motionFrom, tripsFrom } = make(() => ({ data: [] }));

    // A route north from the equator, as in the trips block: [seconds, m/s,
    // a point every N seconds], starting at t0.
    const t0 = Date.UTC(2026, 10, 10, 8, 20);
    const route = (stretches) => {
      const pts = [];
      let t = t0, lat = 0;
      const push = (sp) => pts.push({ lat, lng: 0, recorded_at: new Date(t).toISOString(), speed: sp });
      push(stretches[0][1]);
      for (const [secs, mps, every] of stretches) {
        for (let s = every; s <= secs; s += every) { t += every * 1000; lat += (mps * every) / 111195; push(mps); }
      }
      return pts;
    };
    const end = (pts) => Date.parse(pts[pts.length - 1].recorded_at);
    const DRIVE = [300, 14, 5], PARK = [20, 3, 5];
    const drive = route([DRIVE]);
    const at = end(drive);

    let mo = motionFrom(drive, { ms: at, inPlace: false }, at + 10e3);
    check('breadcrumbs up to the pin are a drive, now', mo?.mode === 'drive' && mo.stale === false, JSON.stringify(mo));
    check('it is timed from the first breadcrumb', mo?.startMs === t0, String(mo?.startMs));

    mo = motionFrom(drive, { ms: at + 4 * 60e3, inPlace: false }, at + 4 * 60e3 + 5e3);
    check('pins going on four minutes after the last breadcrumb: stopped, nothing shown', mo === null, JSON.stringify(mo));

    mo = motionFrom(drive, { ms: at + 20e3, inPlace: true }, at + 25e3);
    check('a newer pin inside a saved place has stopped there, at once', mo === null, JSON.stringify(mo));
    mo = motionFrom(drive, { ms: at + 20e3, inPlace: false }, at + 25e3);
    check('the same pin outside every place is still driving', mo?.mode === 'drive', JSON.stringify(mo));

    mo = motionFrom(drive, { ms: at, inPlace: false }, at + 14 * 60e3);
    check('a phone silent for 14 minutes mid-drive was driving, gone quiet',
      mo?.mode === 'drive' && mo.stale === true, JSON.stringify(mo));

    mo = motionFrom(route([[60, 1, 10]]), { ms: NaN }, t0 + 70e3);
    check('60 m is not a trip, so nothing is shown', mo === null, JSON.stringify(mo));

    mo = motionFrom(route([[600, 1.3, 15]]), null, t0 + 610e3);
    check('a walk on its own is walking', mo?.mode === 'walk', JSON.stringify(mo));

    const jam = route([DRIVE, PARK, [180, 1.3, 15]]);
    mo = motionFrom(jam, { ms: end(jam) }, end(jam) + 5e3);
    check('three minutes at walking pace after a drive is still the drive (a jam)',
      mo?.mode === 'drive' && mo.startMs === t0, JSON.stringify(mo));
    const walked = route([DRIVE, PARK, [420, 1.3, 15]]);
    mo = motionFrom(walked, { ms: end(walked) }, end(walked) + 5e3);
    check('seven minutes on foot after a drive is walking', mo?.mode === 'walk', JSON.stringify(mo));
    check('History itself still splits that walk off at two minutes',
      tripsFrom(jam.slice()).map((x) => x.mode).join('+') === 'drive+walk');

    check('no breadcrumbs, nothing shown', motionFrom([], { ms: at }, at) === null);

    // A drive, a quarter of an hour parked, then a few metres of breadcrumbs:
    // the label belongs to the trip ending NOW, and that one is not a trip.
    const last = drive[drive.length - 1];
    const shuffle = drive.concat([1, 2, 3].map((i) => ({ lat: last.lat + i * 0.00005, lng: 0,
      speed: 0.5, recorded_at: new Date(at + 15 * 60e3 + i * 10e3).toISOString() })));
    mo = motionFrom(shuffle, { ms: end(shuffle) }, end(shuffle) + 5e3);
    check('an earlier drive does not label a few metres now', mo === null, JSON.stringify(mo));

    // readMotion: one read for the family, each window ending at that
    // member's own last sign of life, and a failed read changes nothing.
    const seen = new Date(at).toISOString();
    const rows = drive.map((p) => ({ member_id: 'm1', ...p }));
    let h = make(() => ({ data: rows.slice().reverse() }));
    h.S.members = [{ id: 'm1', last_seen: seen, lat: 1, lng: 1 }, { id: 'm2', last_seen: seen, lat: 1, lng: 1, paused: true }];
    await h.readMotion(['m1', 'm2']);
    const q = h.reads[0];
    check('one read, of breadcrumbs', h.reads.length === 1 && q.table === 'location_history');
    check('scoped to the keep', q.eq.some(([k, v]) => k === 'keep_id' && v === 'k1'));
    check('a paused member is not read', !q.or.includes('m2'), q.or);
    check('the window ends at their last sign of life, times quoted for PostgREST',
      q.or === 'and(member_id.eq.m1,recorded_at.gt."' + new Date(at - 30 * 60e3).toISOString() + '")', q.or);
    check('newest first, so a full page keeps the newest', q.order[1]?.ascending === false && q.limit === 1500);
    check('the rows land oldest first', h.slot('m1').pts.length === drive.length
      && h.slot('m1').pts[0].recorded_at === drive[0].recorded_at);
    check('and say so', h.changed() === 1);

    await h.readMotion(['m1']);
    check('no new sign of life, no second read', h.reads.length === 1);
    h.S.members[0].last_seen = new Date(at + 20e3).toISOString();
    await h.readMotion(['m1']);
    check('a newer pin reads again, a minute behind the newest breadcrumb',
      h.reads.length === 2 && h.reads[1].or.includes(new Date(at - 60e3).toISOString()), h.reads[1]?.or);
    check('rows read twice are kept once', h.slot('m1').pts.length === drive.length);

    h = make(() => ({ data: null, error: { code: '500', message: 'down' } }));
    h.S.members = [{ id: 'm1', last_seen: seen, lat: 1, lng: 1 }];
    await h.readMotion(['m1']);
    check('a failed read leaves the slot empty and says nothing changed',
      h.slot('m1').pts.length === 0 && h.changed() === 0);
    await h.readMotion(['m1']);
    check('and asks again next time', h.reads.length === 2);

    // Never from the Physical activity permission: the privacy page says
    // that never leaves the phone.
    const live = app.slice(app.indexOf('// ── WHAT SOMEONE IS DOING NOW'), app.indexOf('function drawMotionTails'));
    check('the live activity reads no activity-recognition state',
      live.length > 0 && !/activityRecognition|ACTIVITY_RECOGNITION|requestActivity/.test(live.replace(/\/\/.*$/gm, '')));
  }
}

// Stays in History, paired per place (4.12.1). One stay used to be open at a
// time and a "left" ended whichever it was, so someone inside two overlapping
// places (a home next to a school) got the wrong one ended and an invented
// "School, from midnight".
console.log('\napp: History pairs each stay with its own place');
{
  const srcs = ['function distanceM(lat1, lng1, lat2, lng2)',
    'function staysFrom(prior, checkins, dayStartMs, endMs)'].map(cutFromApp);
  if (srcs.some((s) => !s)) {
    check('stay functions found in app.js', false, 'moved or renamed');
  } else {
    const home = { id: 'h', name: 'Home', icon: '🏠', lat: 0, lng: 0, radius_m: 100 };
    const school = { id: 's', name: 'School', icon: '🏫', lat: 0.00105, lng: 0, radius_m: 100 };
    const shop = { id: 'p', name: 'Shop', icon: '🛒', lat: 0.02, lng: 0, radius_m: 100 };
    const S = { places: [home, school, shop] };
    const staysFrom = new Function('S', `${srcs.join('\n')}\nreturn staysFrom;`)(S);
    const day = Date.UTC(2026, 10, 2), hm = (h, m) => day + (h * 60 + m) * 60e3;
    const ci = (type, p, h, m) => ({ type, place: p.icon + ' ' + p.name, place_id: p.id,
      created_at: new Date(hm(h, m)).toISOString() });
    const show = (stays) => stays.map((s) => s.place.split(' ')[1] + ' '
      + (s.fromPrev ? 'midnight' : new Date(s.startMs).toISOString().slice(11, 16)) + '-'
      + (s.stillThere ? 'now' : new Date(s.endMs).toISOString().slice(11, 16))).join(', ');
    const end = hm(20, 0);

    let out = show(staysFrom([ci('arrived', home, -2, 0)], [
      ci('arrived', school, 8, 1), ci('left', home, 8, 3), ci('left', school, 15, 10),
      ci('arrived', home, 15, 12)], day, end));
    check('home next to school: each left ends its own stay',
      out === 'Home midnight-08:03, School 08:01-15:10, Home 15:12-now', out);

    out = show(staysFrom([ci('arrived', home, -2, 0)], [ci('arrived', school, 8, 1),
      ci('left', school, 15, 10)], day, end));
    check('home never left by the fences: both stays shown, home all day',
      out === 'School 08:01-15:10, Home midnight-now', out);

    out = show(staysFrom([ci('arrived', home, -2, 0)], [ci('arrived', shop, 9, 0),
      ci('left', shop, 9, 30)], day, end));
    check('an arrival somewhere apart still ends a stay whose departure was lost',
      out === 'Home midnight-09:00, Shop 09:00-09:30', out);

    out = show(staysFrom([ci('arrived', home, -30, 0), ci('arrived', school, -10, 0),
      ci('left', home, -9, 58)], [ci('left', school, 15, 0)], day, end));
    check('inside one of two overlapping places at midnight: that one from midnight',
      out === 'School midnight-15:00', out);

    out = show(staysFrom([], [ci('left', shop, 7, 0)], day, end));
    check('a left with no arrival still reads as a stay from midnight', out === 'Shop midnight-07:00', out);

    const old = { type: 'arrived', place: '🏠 Home', place_id: null, created_at: new Date(hm(7, 0)).toISOString() };
    out = show(staysFrom([], [old, { ...old, type: 'left', created_at: new Date(hm(8, 0)).toISOString() }], day, end));
    check('rows from before place_id existed pair on the place text', out === 'Home 07:00-08:00', out);
  }
}

console.log('\napp: Share journal sends the whole journal');
{
  const src = cutFromApp('function diagnosticsText(d, now)');
  if (!src) {
    check('diagnosticsText found in app.js', false, 'moved or renamed');
  } else {
    const diagnosticsText = new Function(`${src}\nreturn diagnosticsText;`)();
    const t0 = Date.UTC(2026, 10, 2, 7, 0, 0);
    const entries = Array.from({ length: 120 }, (_, i) => ({ t: t0 + i * 61e3, e: 'line ' + i }));
    const now = new Date(t0 + 3 * 3600e3);
    const text = diagnosticsText({ rows: [['App version', '4.12.1 (83)'], [' · judged stationary', '3']],
      entries, exits: [] }, now);
    const lines = text.split('\n');
    const off = -now.getTimezoneOffset();
    const tz = 'UTC' + (off < 0 ? '-' : '+') + String(Math.floor(Math.abs(off) / 60)).padStart(2, '0') + ':'
      + String(Math.abs(off) % 60).padStart(2, '0');
    check('the header says which offset the times are in', lines[0].includes('(times are ' + tz + ')'), lines[0]);
    check('every journal line is in it, not the 40 on screen',
      lines.filter((l) => / · line \d+$/.test(l)).length === 120);
    const first = lines.findIndex((l) => l.endsWith(' · line 0'));
    check('oldest first', first > 0 && lines[first + 119].endsWith(' · line 119'));
    check('the readout rows come first', lines.includes('App version: 4.12.1 (83)')
      && lines.indexOf('App version: 4.12.1 (83)') < first);
    check('times carry seconds', /\d{2}:\d{2}:\d{2}/.test(lines[first]), lines[first]);
    check('no process-death heading when there were none', !text.includes('Process deaths'));
    const withExit = diagnosticsText({ rows: [], entries: [],
      exits: [{ t: t0, reason: 'LOW_MEMORY', desc: 'killed' }] }, now);
    check('process deaths are listed when there were some', /Process deaths[^\n]*\n[^\n]* · LOW_MEMORY: killed\n/.test(withExit));
  }
  const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(REPO, 'app.js'), 'utf8');
  check('the Share journal button reaches its handler', /data-action="share-diag"/.test(html)
    && /'share-diag': shareDiagnostics,/.test(app));
}

// The phone's database password (4.13.1): every character equally likely.
// A byte from 228 (4 x 57) up is skipped, not folded back into the first 28
// characters as a plain remainder would.
{
  const src = cutFromApp('function pvDbPassword()');
  check('app.js pvDbPassword found', !!src, 'moved or renamed');
  if (src) {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    // Bytes 228..255 come first, then 0 onwards: only the second run counts.
    let next = 228;
    const stub = { getRandomValues: (b) => { for (let i = 0; i < b.length; i++) { b[i] = next; next = (next + 1) % 256; } return b; } };
    const pw = new Function('crypto', src + '\nreturn pvDbPassword();')(stub);
    check('pvDbPassword skips bytes from 228 up', pw === A.slice(0, 32), pw);
    const real = new Function('crypto', src + '\nreturn pvDbPassword;')(globalThis.crypto ?? (await import('node:crypto')).webcrypto);
    const seen = new Set();
    let ok = true;
    for (let i = 0; i < 400; i++) {
      const p = real();
      if (p.length !== 32 || [...p].some((c) => !A.includes(c))) ok = false;
      for (const c of p) seen.add(c);
    }
    check('pvDbPassword: 32 characters from its alphabet, every one in use', ok && seen.size === A.length, seen.size + ' of ' + A.length);
  }
}

// The suite read src/index.js as TEXT for the --from checks above and never
// asked Node whether it was valid JavaScript. So it reported 39/39 on a
// wizard that would not start: a patch had left literal newlines inside
// string literals, and `npm start` died with SyntaxError on line 341.
//
// Passing tests on a program that cannot load is the worst kind of green.
// `node --check` parses without executing, which matters here because
// importing index.js would launch the wizard.
{
  const files = fs.readdirSync(path.join(HERE, 'src'))
    .filter((f) => f.endsWith('.js'))
    .map((f) => path.join('src', f))
    .concat(['test.mjs']);

  for (const rel of files) {
    let err = '';
    try {
      execFileSync(process.execPath, ['--check', path.join(HERE, rel)],
        { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) {
      err = String(e.stderr || e.message).split('\n').find((l) => /Error/.test(l)) || 'failed to parse';
    }
    check(`${rel} parses`, !err, err);
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
