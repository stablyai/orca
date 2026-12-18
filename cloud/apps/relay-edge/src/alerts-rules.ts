// Edge alert rules over per-window counts (alerts.ts reads them). Every message carries counts and
// shares only: never a user, host, device or connection id.

export type AlertsEnv = {
  ACCOUNT_ID: string
  DATASET: string
  ENVIRONMENT: string
  AE_READ_TOKEN: string
  ALERT_WEBHOOK_URL: string
  // Below this many hellos (phone_open + control_active) per window, ratio rules stay quiet.
  // Default 200; scale it with the cohort on the edge.
  MIN_VOLUME?: string
  // The edge's public origin; each run probes it (alerts-probe.ts). Absent: no probe.
  EDGE_PROBE_URL?: string
  // reconnect-surge fires at max(3x the previous window, this) control hellos. Default 50.
  RECONNECT_SURGE_MIN?: string
  // cloudflare-errors (alerts-cloudflare.ts): skipped while CF_GRAPHQL_TOKEN (secret, Account
  // Analytics: Read) is unset. Script defaults to 'orca-relay-edge'; CF_DO_NAMESPACE_IDS
  // (comma-separated) adds the edge's Durable Object namespaces. Fires above CF_ERRORS_MIN (20)
  // errors and CF_ERRORS_PCT (1) percent of invocations per window.
  CF_GRAPHQL_TOKEN?: string
  // '1': use AE_READ_TOKEN for the GraphQL query when CF_GRAPHQL_TOKEN is unset.
  CF_GRAPHQL_USE_AE_TOKEN?: string
  CF_SCRIPT_NAME?: string
  CF_DO_NAMESPACE_IDS?: string
  CF_ERRORS_MIN?: string
  CF_ERRORS_PCT?: string
  // Edge-native director (director.ts), per path (regions, assign, resolve, connect) per window:
  // below DIRECTOR_MIN_VOLUME requests (default 20) the share rules stay quiet. director-5xx fires
  // above DIRECTOR_5XX_PCT (default 2) percent 5xx, director-4xx above DIRECTOR_4XX_PCT (default 10)
  // percent 4xx; director-assign-elsewhere at DIRECTOR_ELSEWHERE_MIN (default 5) 'assign:elsewhere'.
  DIRECTOR_MIN_VOLUME?: string
  DIRECTOR_5XX_PCT?: string
  DIRECTOR_4XX_PCT?: string
  DIRECTOR_ELSEWHERE_MIN?: string
  // Comma-separated paths the clients' director hostname routes to this edge ('assign,resolve').
  // Only these can fire director-silent; empty (default) turns it off. Add a path when it moves,
  // remove it when it moves back, so a deliberate rollback does not page.
  DIRECTOR_ROUTED_PATHS?: string
}

export type Thresholds = {
  minVolume: number
  surgeMin: number
  cfErrorsMin: number
  cfErrorsPct: number
  directorMinVolume: number
  director5xxPct: number
  director4xxPct: number
  directorElsewhereMin: number
  directorRouted: readonly DirectorPath[]
}

// The director's client paths, as handleDirector (director.ts) labels them '<path>:<status>'.
export const DIRECTOR_PATHS = ['regions', 'assign', 'resolve', 'connect'] as const
export type DirectorPath = (typeof DIRECTOR_PATHS)[number]
// 'director' labels under a path prefix that are not a request's status: the host object's own
// records of an assign (host-relay-director.ts). Each such request is also recorded 'assign:503'
// or 'assign:200' by the Worker, so they are left out of the path's request count.
export const DIRECTOR_NON_STATUS_LABELS = ['assign:elsewhere', 'assign:take_back']

function positive(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return value !== undefined && value !== '' && Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

export function thresholds(env: AlertsEnv): Thresholds {
  return {
    minVolume: positive(env.MIN_VOLUME, 200),
    surgeMin: positive(env.RECONNECT_SURGE_MIN, 50),
    cfErrorsMin: positive(env.CF_ERRORS_MIN, 20),
    cfErrorsPct: positive(env.CF_ERRORS_PCT, 1),
    directorMinVolume: positive(env.DIRECTOR_MIN_VOLUME, 20),
    director5xxPct: positive(env.DIRECTOR_5XX_PCT, 2),
    director4xxPct: positive(env.DIRECTOR_4XX_PCT, 10),
    directorElsewhereMin: positive(env.DIRECTOR_ELSEWHERE_MIN, 5),
    directorRouted: routedPaths(env.DIRECTOR_ROUTED_PATHS)
  }
}

// Unknown names are dropped: a typo turns that path's silence rule off, never the alerts.
function routedPaths(value: string | undefined): DirectorPath[] {
  const names = (value ?? '').split(',').map((p) => p.trim().toLowerCase())
  return DIRECTOR_PATHS.filter((path) => names.includes(path))
}

export const WINDOW_MIN = 15
// Per window, whatever the volume.
const ADMIN_FAILURES_MIN = 3
const LOW_VOLUME_4401_MIN = 5
// Unjudged refreshes are routine at a low level (cold isolates, brief auth blips): in production,
// many 15 min windows have some and several reach hundreds to about 1,200 with no mass close,
// while a real outage window reached about 2,600. These floors sit above that baseline.
const AUTH_HELD_MIN = 200
const KEYS_UNAVAILABLE_REFRESH_MIN = 1500
// Director share rules also need this many failing answers, so a handful at the volume floor
// (1 of 20 is 5%) does not page.
const DIRECTOR_5XX_MIN = 5
const DIRECTOR_4XX_MIN = 10
// Admin labels that are an answer the director expects ('<op>:<outcome>'); anything else (a status
// such as assign:401, or stale / conflict / error) is a failure.
export const ADMIN_SUCCESS_LABELS = [
  'assign:applied',
  'assign:unchanged',
  'export:exported',
  'export:busy',
  'erase:erased',
  'erase:busy',
  'erase:mismatch',
  'drain:drained',
  'drain:idle'
]

export type Counts = Record<string, number>
// `prior` is the previous window; rules that compare against it never count as breaching "before".
export type Rule = { id: string; describe: (now: Counts) => string; breach: (c: Counts, t: Thresholds, prior?: Counts) => boolean }

const quoted = (labels: string[]) => labels.map((l) => `'${l}'`).join(', ')
// Per path: requests (every '<path>:<status>'), 4xx and 5xx; config problems; hosts not placed here.
const DIRECTOR_SQL = [
  ...DIRECTOR_PATHS.flatMap((path) => [
    `sumIf(_sample_interval, blob1 = 'director' AND startsWith(blob2, '${path}:') AND blob2 NOT IN (${quoted(DIRECTOR_NON_STATUS_LABELS)})) AS director_${path},`,
    `sumIf(_sample_interval, blob1 = 'director' AND startsWith(blob2, '${path}:4')) AS director_${path}_4xx,`,
    `sumIf(_sample_interval, blob1 = 'director' AND startsWith(blob2, '${path}:5')) AS director_${path}_5xx,`
  ]),
  `sumIf(_sample_interval, blob1 = 'director' AND startsWith(blob2, 'config:')) AS director_config_invalid,`,
  `sumIf(_sample_interval, blob1 = 'director' AND blob2 = 'assign:elsewhere') AS director_assign_elsewhere,`
].map((line) => `  ${line}`).join('\n')

// Counts per window, weighted by Analytics Engine sampling.
export const SQL = (dataset: string, fromMin: number, toMin: number) => `
SELECT
  sumIf(_sample_interval, blob1 = 'phone_open') AS phone_open,
  sumIf(_sample_interval, blob1 = 'control_active') AS control_active,
  sumIf(_sample_interval, blob1 = 'control_active' AND blob2 IN ('new', 'rebind')) AS reconnects,
  sumIf(_sample_interval, blob1 = 'refuse' AND endsWith(blob2, ':4401')) AS refuse_4401,
  sumIf(_sample_interval, blob1 = 'refuse' AND (endsWith(blob2, ':4429') OR endsWith(blob2, ':4503'))) AS refuse_busy,
  sumIf(_sample_interval, blob1 = 'control_close') AS control_close,
  sumIf(_sample_interval, blob1 = 'db_op') AS db_ops,
  sumIf(_sample_interval, blob1 = 'db_op' AND blob2 != 'ok') AS db_failures,
  sumIf(_sample_interval, blob1 = 'auth_expired_held' AND blob2 = 'held') AS auth_held,
  sumIf(_sample_interval, blob1 = 'auth_refresh' AND blob2 = 'keys_unavailable') AS refresh_keys_unavailable,
  sumIf(_sample_interval, blob1 = 'admin' AND blob2 NOT IN (${ADMIN_SUCCESS_LABELS.map((l) => `'${l}'`).join(', ')})) AS admin_failures,
${DIRECTOR_SQL}
  sum(_sample_interval) AS events
FROM ${dataset}
WHERE timestamp > NOW() - INTERVAL '${fromMin}' MINUTE AND timestamp <= NOW() - INTERVAL '${toMin}' MINUTE
FORMAT JSON`

// Analytics Engine has no conditional quantile, so database latency is its own query.
export const DB_P95_SQL = (dataset: string, fromMin: number, toMin: number) => `
SELECT quantileExactWeighted(0.95)(double1, _sample_interval) AS db_p95_ms
FROM ${dataset}
WHERE blob1 = 'db_op' AND timestamp > NOW() - INTERVAL '${fromMin}' MINUTE AND timestamp <= NOW() - INTERVAL '${toMin}' MINUTE
FORMAT JSON`

const pct = (a: number, b: number) => (b > 0 ? (100 * a) / b : 0)
const hellos = (c: Counts) => c.phone_open + c.control_active

const directorRequests = (c: Counts, path: DirectorPath) => c[`director_${path}`] ?? 0
// An assign for a host held elsewhere is answered 503 too; it has its own rule
// (director-assign-elsewhere), so it is not counted as a failure here.
const director5xx = (c: Counts, path: DirectorPath) =>
  Math.max(0, (c[`director_${path}_5xx`] ?? 0) - (path === 'assign' ? (c.director_assign_elsewhere ?? 0) : 0))
const director4xx = (c: Counts, path: DirectorPath) => c[`director_${path}_4xx`] ?? 0

function directorShareRule(path: DirectorPath, kind: '5xx' | '4xx'): Rule {
  const failing = kind === '5xx' ? director5xx : director4xx
  const minimum = kind === '5xx' ? DIRECTOR_5XX_MIN : DIRECTOR_4XX_MIN
  return {
    id: `director-${kind}-${path}`,
    breach: (c, t) =>
      directorRequests(c, path) >= t.directorMinVolume &&
      failing(c, path) >= minimum &&
      pct(failing(c, path), directorRequests(c, path)) > (kind === '5xx' ? t.director5xxPct : t.director4xxPct),
    describe: (c) => `director /v1/${path} ${kind} ${failing(c, path)} = ${pct(failing(c, path), directorRequests(c, path)).toFixed(1)}% of ${directorRequests(c, path)} requests in ${WINDOW_MIN} min`
  }
}

const DIRECTOR_RULES: Rule[] = [
  {
    // A malformed DIRECTOR_* setting, recorded once per isolate that reads it (director-config.ts):
    // the endpoints are then off (requests fall through to the relay's own routes: assign, resolve
    // and regions answer 404) or a feature (authOrigin, an alias) is silently off. Never expected,
    // so any one pages.
    id: 'director-config-invalid',
    breach: (c) => (c.director_config_invalid ?? 0) > 0,
    describe: (c) => `${c.director_config_invalid ?? 0} director config problems recorded in ${WINDOW_MIN} min (relay_edge_director_config_invalid in the edge's logs names them)`
  },
  // 5xx: the edge failed (host object unreachable, no relay keys, unavailable assignment). Clients
  // retry, but a path that keeps failing is a path to move back.
  ...DIRECTOR_PATHS.map((path) => directorShareRule(path, '5xx')),
  // 4xx: expired relay tokens (401, the desktop refreshes and retries), revoked phone credentials
  // and rate limits are routine at a low share, unlike a 4401 (auth-refusals pages at 0.5%). A
  // share well above that means the edge is refusing good clients (keys, schema, host identity).
  ...DIRECTOR_PATHS.map((path) => directorShareRule(path, '4xx')),
  {
    // An assign for a host whose row names another relay (host-relay-director.ts): the desktop is
    // told to retry and keeps reaching a director that will not place it.
    id: 'director-assign-elsewhere',
    breach: (c, t) => (c.director_assign_elsewhere ?? 0) >= t.directorElsewhereMin,
    describe: (c) => `${c.director_assign_elsewhere ?? 0} assigns for hosts held elsewhere in ${WINDOW_MIN} min`
  },
  // A routed path (DIRECTOR_ROUTED_PATHS) that had traffic went silent while the edge's own traffic
  // carries on: its routing (DNS, the front door, a route rule) broke or moved without the list.
  ...DIRECTOR_PATHS.map((path): Rule => ({
    id: `director-silent-${path}`,
    breach: (c, t, prior) =>
      t.directorRouted.includes(path) &&
      prior !== undefined &&
      directorRequests(prior, path) >= t.directorMinVolume &&
      directorRequests(c, path) === 0 &&
      hellos(c) >= t.minVolume,
    describe: (c) => `no director /v1/${path} requests in ${WINDOW_MIN} min while the edge saw ${hellos(c)} hellos`
  }))
]

export const RULES: Rule[] = [
  {
    // 4401 disables phone credentials; a spike means the edge is wrongly refusing good clients.
    id: 'auth-refusals',
    breach: (c, t) => hellos(c) >= t.minVolume && pct(c.refuse_4401, hellos(c)) > 0.5,
    describe: (c) => `4401 refusals ${c.refuse_4401} = ${pct(c.refuse_4401, hellos(c)).toFixed(2)}% of hellos`
  },
  {
    id: 'busy-refusals',
    breach: (c, t) => hellos(c) >= t.minVolume && pct(c.refuse_busy, hellos(c)) > 5,
    describe: (c) => `4429/4503 refusals ${c.refuse_busy} = ${pct(c.refuse_busy, hellos(c)).toFixed(1)}% of hellos`
  },
  {
    id: 'database',
    breach: (c) => c.db_ops >= 20 && (pct(c.db_failures, c.db_ops) > 1 || c.db_p95_ms > 300),
    describe: (c) => `database failures ${pct(c.db_failures, c.db_ops).toFixed(1)}% of ${c.db_ops} ops, p95 ${Math.round(c.db_p95_ms)} ms`
  },
  {
    // Mass drop: control closes jump to 3x the previous window.
    id: 'mass-drop',
    breach: (c, t, prior) => prior !== undefined && c.control_close >= t.minVolume && c.control_close > 3 * Math.max(1, prior.control_close),
    describe: (c) => `control closes ${c.control_close} in ${WINDOW_MIN} min, over 3x the previous window`
  },
  {
    // Mass drop with no close events (object reset or eviction drops sockets silently): the
    // desktops come back, so control hellos jump. Floor keeps a small cohort's noise quiet.
    id: 'reconnect-surge',
    breach: (c, t, prior) => prior !== undefined && (c.reconnects ?? 0) >= Math.max(3 * (prior.reconnects ?? 0), t.surgeMin),
    describe: (c) => `control hellos ${c.reconnects ?? 0} in ${WINDOW_MIN} min, at least 3x the previous window`
  },
  {
    // The director's calls failing (bad signature, stale or conflicting pushes, errors).
    id: 'admin-failures',
    breach: (c) => c.admin_failures >= ADMIN_FAILURES_MIN,
    describe: (c) => `${c.admin_failures} failed admin calls in ${WINDOW_MIN} min`
  },
  {
    // Below the share rules' volume a handful of 4401s is still worth a look.
    id: 'auth-refusals-low-volume',
    breach: (c, t) => hellos(c) < t.minVolume && c.refuse_4401 >= LOW_VOLUME_4401_MIN,
    describe: (c) => `4401 refusals ${c.refuse_4401} in ${WINDOW_MIN} min at low volume (${hellos(c)} hellos)`
  },
  {
    // Controls kept past their token's expiry because relay keys are unavailable (host-relay.ts):
    // the hold hides the outage from the 4401 rules until it runs out. Unjudged refreshes keep it
    // firing for the whole outage once new holds stop (each token is held once).
    id: 'auth-keys-unavailable',
    breach: (c) => (c.auth_held ?? 0) >= AUTH_HELD_MIN || (c.refresh_keys_unavailable ?? 0) >= KEYS_UNAVAILABLE_REFRESH_MIN,
    describe: (c) => `${c.auth_held ?? 0} controls held past expiry for unavailable relay keys, ${c.refresh_keys_unavailable ?? 0} unjudged refreshes in ${WINDOW_MIN} min`
  },
  {
    // Dead man: traffic stopped (the edge or its metrics went silent) after a window that had some.
    id: 'silent',
    breach: (c, t, prior) => prior !== undefined && prior.events >= t.minVolume && c.events === 0,
    describe: () => `no edge events in ${WINDOW_MIN} min`
  },
  {
    // Worker / Durable Object invocations that ended in an error (Cloudflare GraphQL; absent when
    // CF_GRAPHQL_TOKEN is unset, and then never breaching).
    id: 'cloudflare-errors',
    breach: (c, t) => (c.cf_errors ?? 0) > t.cfErrorsMin && pct(c.cf_errors ?? 0, c.cf_invocations ?? 0) > t.cfErrorsPct,
    describe: (c) => `Worker/Durable Object errors ${c.cf_errors} = ${pct(c.cf_errors ?? 0, c.cf_invocations ?? 0).toFixed(1)}% of ${c.cf_invocations} invocations in ${WINDOW_MIN} min`
  },
  ...DIRECTOR_RULES
]
