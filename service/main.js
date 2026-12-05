import http from 'node:http';

/**
 * Abacus.AI usage provider for OpenChamber.
 *
 * OpenChamber posts one call, `usage.read`, to this service at POST /quota,
 * with `input.credentials.abacus` set to the credential OpenCode holds for the
 * `abacus` provider (an API key). The service asks Abacus.AI's account
 * endpoint for the monthly compute credits and answers in the shape a
 * built-in provider computes.
 */

const PORT = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
if (!PORT || !TOKEN) {
  console.error('[abacus-usage] OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required');
  process.exit(1);
}

const QUOTA_PATH = '/quota';
const WIRE_VERSION = 1;
const PROVIDER = 'abacus';
const ACCOUNT_URL = (process.env.ABACUS_ACCOUNT_URL ?? 'https://routellm.abacus.ai/v1/account').replace(/\/+$/, '');
const ERROR_MAX = 2_000;

const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const readBody = (req) => new Promise((resolve, reject) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => resolve(body));
  req.on('error', reject);
});

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

const toNumber = (value) => {
  if (isNumber(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};

const bearerOf = (credential) => {
  if (credential === null || typeof credential !== 'object') return undefined;
  return credential.type === 'api' ? credential.key : credential.access;
};

const formatCredits = (value) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value);

// OpenChamber starts this service with the system's LANG, LC_* and TZ, so the
// default Intl locale and time zone are the user's own.
const LANGUAGE = new Intl.DateTimeFormat().resolvedOptions().locale.split('-')[0];

// Row names. A name OpenChamber knows (`monthly`, `credits`, `usage`) it
// translates itself; any other is shown as written. Languages listed here get
// the more precise names; every other language falls back to OpenChamber's
// own. To add one, add a line keyed by the language code (the part before the
// "-" in "es-ES").
const ROW_NAMES = {
  en: { renewal: 'Renewal', credits: 'Credits left', used: 'Used' },
  es: { renewal: 'Renovación', credits: 'Créditos disponibles', used: 'Usado' },
  de: { renewal: 'Erneuerung', credits: 'Verfügbare Credits', used: 'Verbraucht' },
  fr: { renewal: 'Renouvellement', credits: 'Crédits restants', used: 'Utilisé' },
  pt: { renewal: 'Renovação', credits: 'Créditos disponíveis', used: 'Usado' },
  it: { renewal: 'Rinnovo', credits: 'Crediti disponibili', used: 'Usato' },
  zh: { renewal: '续订', credits: '剩余积分', used: '已使用' },
  ja: { renewal: '更新', credits: '残りクレジット', used: '使用済み' },
  ko: { renewal: '갱신', credits: '남은 크레딧', used: '사용됨' },
  hi: { renewal: 'नवीनीकरण', credits: 'उपलब्ध क्रेडिट', used: 'उपयोग किया गया' },
  ar: { renewal: 'التجديد', credits: 'الرصيد المتاح', used: 'المستخدم' },
  ru: { renewal: 'Продление', credits: 'Доступно кредитов', used: 'Использовано' },
};
const FALLBACK_NAMES = { renewal: 'monthly', credits: 'credits', used: 'usage' };
const LABELS = ROW_NAMES[LANGUAGE] ?? FALLBACK_NAMES;

// "lun, 28 dic, 7:15" in Spanish, "Mon, Dec 28, 7:15" in English. No year:
// OpenChamber shortens any number of four digits or more ("2026" → "2 mil").
const formatResetDate = (epochMs) => new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hourCycle: 'h23',
}).format(new Date(epochMs));

const failure = (error, configured = true) => ({
  ok: false,
  configured,
  error: String(error).slice(0, ERROR_MAX),
  usage: null,
});

const readUsage = async (credential) => {
  const key = bearerOf(credential);
  if (!key) return failure('Not configured', false);

  let response;
  try {
    response = await fetch(ACCOUNT_URL, {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return failure(`Abacus did not answer at ${ACCOUNT_URL}: ${reason}`);
  }

  if (response.status === 401 || response.status === 403) {
    return failure('Abacus refused the key. Store a working key for the abacus provider in Settings → Providers.');
  }
  if (response.status === 402) {
    return failure('Abacus says this account has to pay before it serves requests.');
  }
  if (response.status === 404 || response.status === 405) {
    return failure('Abacus has no account endpoint at this address.');
  }
  if (!response.ok) {
    return failure(`Abacus answered ${response.status}.`);
  }

  let body;
  try {
    body = await response.json();
  } catch {
    return failure('Abacus answered with something other than JSON.');
  }

  const granted = toNumber(body?.credits_granted);
  const used = toNumber(body?.credits_used);
  if (granted === null || used === null || granted <= 0) {
    return failure('Abacus did not report a credit balance.');
  }

  const remaining = Math.max(0, granted - used);
  const usedPercent = Math.min(100, Math.max(0, (used / granted) * 100));
  const resetMs = typeof body?.credits_reset_at === 'string' ? Date.parse(body.credits_reset_at) : Number.NaN;
  const plan = [body?.plan, body?.subscription_tier].find((value) => typeof value === 'string' && value.trim() !== '') ?? null;

  // OpenChamber draws one row per window, in insertion order: the window's
  // name on the left, its valueLabel (or percentage) on the right.
  const windows = {};
  if (Number.isFinite(resetMs)) {
    // The reset date goes in valueLabel so it sits on the right; with resetAt,
    // OpenChamber would put it next to the name and drop the time once the
    // reset is over a week away.
    windows[LABELS.renewal] = {
      usedPercent: null,
      windowSeconds: null,
      resetAt: null,
      valueLabel: formatResetDate(resetMs),
    };
  }
  windows[LABELS.credits] = {
    usedPercent: null,
    windowSeconds: null,
    resetAt: null,
    valueLabel: `${formatCredits(remaining)} / ${formatCredits(granted)}`,
  };
  // valueLabel fixes the number to the share used, so it matches its name
  // whatever OpenChamber's usage/remaining toggle says; usedPercent still
  // colours it (amber from 50%, red from 80%) and draws the bar.
  windows[LABELS.used] = {
    usedPercent,
    valueLabel: `${Math.round(usedPercent)}%`,
    windowSeconds: null,
    resetAt: null,
  };

  return {
    ok: true,
    configured: true,
    planLabel: plan,
    usage: { windows },
  };
};

const isUsageRequest = (wire) => (
  wire !== null
  && typeof wire === 'object'
  && wire.v === WIRE_VERSION
  && wire.method === 'usage.read'
  && wire.input !== null
  && typeof wire.input === 'object'
  && wire.input.credentials !== null
  && typeof wire.input.credentials === 'object'
  && !Array.isArray(wire.input.credentials)
);

const server = http.createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    send(res, 401, { error: 'unauthorized' });
    return;
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/health') {
    send(res, 200, { ok: true });
    return;
  }
  if (url.pathname !== QUOTA_PATH || req.method !== 'POST') {
    send(res, 404, { error: 'not-found' });
    return;
  }

  readBody(req).then(async (raw) => {
    let wire;
    try {
      wire = JSON.parse(raw);
    } catch {
      send(res, 400, { error: 'bad-json' });
      return;
    }
    if (!isUsageRequest(wire)) {
      send(res, 400, { error: 'not-a-usage-call' });
      return;
    }
    const data = await readUsage(wire.input.credentials[PROVIDER]);
    send(res, 200, { ok: true, data });
  }).catch(() => send(res, 500, { error: 'could-not-read-request' }));
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[abacus-usage] listening on 127.0.0.1:${PORT}`);
});
