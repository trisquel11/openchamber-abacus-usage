import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import http from 'node:http';

const TOKEN = 'smoke-token';
const SERVICE_PORT = 4591;
const GOOD_KEY = 'good-key';

let fakeMode = 'ok';
const fake = http.createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${GOOD_KEY}`) {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: 'User not logged in' }));
    return;
  }
  if (fakeMode === 'reject') {
    res.writeHead(401);
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    credits_used: 7307.24,
    credits_granted: 20802.19,
    plan_credits: 20000,
    credits_reset_at: '2026-12-28T06:15:22+00:00',
    subscription_tier: 'basic',
    plan: 'Basic',
  }));
});

const listen = (server, port) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => resolve(server.address().port));
});

const close = (server) => new Promise((resolve) => server.close(() => resolve()));

const post = (body, token = TOKEN) => fetch(`http://127.0.0.1:${SERVICE_PORT}/quota`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});

const wire = (credentials) => ({
  v: 1,
  requestId: 'smoke',
  method: 'usage.read',
  provider: 'abacus',
  input: { credentials },
});

const waitForService = async () => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${SERVICE_PORT}/health`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('service did not start');
};

const fakePort = await listen(fake, 0);
const child = spawn(process.execPath, ['service/main.js'], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env,
    LANG: 'es_ES.UTF-8',
    LC_ALL: 'es_ES.UTF-8',
    TZ: 'Europe/Madrid',
    OPENCHAMBER_SERVICE_PORT: String(SERVICE_PORT),
    OPENCHAMBER_SERVICE_TOKEN: TOKEN,
    ABACUS_ACCOUNT_URL: `http://127.0.0.1:${fakePort}/v1/account`,
  },
  stdio: 'ignore',
});

try {
  await waitForService();

  const health = await fetch(`http://127.0.0.1:${SERVICE_PORT}/health`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(health.status, 200);

  const unauthorized = await fetch(`http://127.0.0.1:${SERVICE_PORT}/health`);
  assert.equal(unauthorized.status, 401);

  const malformed = await post({ hello: 'world' });
  assert.equal(malformed.status, 400);

  const ok = await (await post(wire({ abacus: { type: 'api', key: GOOD_KEY } }))).json();
  assert.equal(ok.ok, true);
  assert.equal(ok.data.ok, true);
  assert.equal(ok.data.planLabel, 'Basic');
  const windows = ok.data.usage.windows;
  assert.deepEqual(Object.keys(windows), ['Renovación', 'Créditos disponibles', 'Usado']);
  assert.equal(windows.Renovación.valueLabel, 'lun, 28 dic, 7:15');
  assert.equal(windows.Renovación.resetAt, null);
  assert.equal(windows['Créditos disponibles'].valueLabel, '13,495 / 20,802');
  assert.ok(Math.abs(windows.Usado.usedPercent - (7307.24 / 20802.19) * 100) < 1e-9);
  assert.equal(windows.Usado.valueLabel, '35%');

  const refused = await (await post(wire({ abacus: { type: 'api', key: 'bad-key' } }))).json();
  assert.equal(refused.data.ok, false);
  assert.equal(refused.data.configured, true);
  assert.match(refused.data.error, /refused the key/);

  fakeMode = 'reject';
  const rejected = await (await post(wire({ abacus: { type: 'api', key: GOOD_KEY } }))).json();
  assert.equal(rejected.data.ok, false);
  assert.match(rejected.data.error, /refused the key/);

  const missing = await (await post(wire({}))).json();
  assert.equal(missing.data.ok, false);
  assert.equal(missing.data.configured, false);

  console.log('smoke: all checks passed');
} finally {
  child.kill();
  await close(fake);
}
