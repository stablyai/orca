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
  // Edge-native director (director.ts), per path (regions, assign, resolve, connect) per window,
  // read by its own query (DIRECTOR_SQL) so a failure there never stops the rules above:
  // - below DIRECTOR_MIN_VOLUME requests (default 20) the share rules stay quiet;
  // - director-5xx: above DIRECTOR_5XX_PCT (default 2) percent 5xx;
  // - director-401: above DIRECTOR_401_PCT_<PATH> percent 401 (defaults: ASSIGN 25, RESOLVE 40,
  //   REGIONS 25, CONNECT 25), at least 10;
  // - director-4xx (every 4xx but 401): above DIRECTOR_4XX_PCT (default 2) percent and at least
  //   DIRECTOR_4XX_MIN (default 10);
  // - director-assign-elsewhere: DIRECTOR_ELSEWHERE_MIN (default 5, at least 1) 'assign:elsewhere';
  // - director-resolve-unassigned: DIRECTOR_UNASSIGNED_MIN (default 200, at least 1) 'resolve:unassigned'.
  DIRECTOR_MIN_VOLUME?: string
  DIRECTOR_5XX_PCT?: string
  DIRECTOR_401_PCT_REGIONS?: string
  DIRECTOR_401_PCT_ASSIGN?: string
  DIRECTOR_401_PCT_RESOLVE?: string
  DIRECTOR_401_PCT_CONNECT?: string
  DIRECTOR_4XX_PCT?: string
  DIRECTOR_4XX_MIN?: string
  DIRECTOR_ELSEWHERE_MIN?: string
  DIRECTOR_UNASSIGNED_MIN?: string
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
  director401Pct: Record<DirectorPath, number>
  director4xxPct: number
  director4xxMin: number
  directorElsewhereMin: number
  directorUnassignedMin: number
  directorRouted: readonly DirectorPath[]
}

// The director's client paths, as handleDirector (director.ts) labels them '<path>:<status>'.
export const DIRECTOR_PATHS = ['regions', 'assign', 'resolve', 'connect'] as const
export type DirectorPath = (typeof DIRECTOR_PATHS)[number]
// 'director' labels under a path prefix that are not a request's status: the host object's own
// records of an assign (host-relay/director-placement.ts) and the Worker's of a resolve for a host not held
// here (director.ts). Each such request is also recorded with its status ('assign:503',
// 'assign:200', 'resolve:503'), so they are left out of the path's request count.
export const DIRECTOR_NON_STATUS_LABELS = [
  'assign:elsewhere',
  'assign:owner_claim',
  'assign:take_back',
  'resolve:unassigned'
]

function positive(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return value !== undefined && value !== '' && Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : fallback
}

export function thresholds(env: AlertsEnv): Thresholds {
  return {
    minVolume: positive(env.MIN_VOLUME, 200),
    surgeMin: positive(env.RECONNECT_SURGE_MIN, 50),
    cfErrorsMin: positive(env.CF_ERRORS_MIN, 20),
    cfErrorsPct: positive(env.CF_ERRORS_PCT, 1),
    directorMinVolume: positive(env.DIRECTOR_MIN_VOLUME, 20),
    director5xxPct: positive(env.DIRECTOR_5XX_PCT, 2),
    director401Pct: {
      regions: positive(env.DIRECTOR_401_PCT_REGIONS, 25),
      assign: positive(env.DIRECTOR_401_PCT_ASSIGN, 25),
      resolve: positive(env.DIRECTOR_401_PCT_RESOLVE, 40),
      connect: positive(env.DIRECTOR_401_PCT_CONNECT, 25)
    },
    director4xxPct: positive(env.DIRECTOR_4XX_PCT, 2),
    director4xxMin: positive(env.DIRECTOR_4XX_MIN, 10),
    // Count rules: 0 would page on every run.
    directorElsewhereMin: Math.max(1, positive(env.DIRECTOR_ELSEWHERE_MIN, 5)),
    directorUnassignedMin: Math.max(1, positive(env.DIRECTOR_UNASSIGNED_MIN, 200)),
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
// In production, under about 100 a window even in a reconnect wave; desktops looping on a stale epoch
// reached thousands.
const CONTROL_4409_MIN = 500
// Director share rules also need this many failing answers, so a handful at the volume floor
// (1 of 20 is 5%) does not page.
const DIRECTOR_5XX_MIN = 5
const DIRECTOR_401_MIN = 10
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
  'drain:idle',
  // Read-only answers (the director's /v1/resolve, the edge host census): every outcome is an answer.
  'verify:verified',
  'verify:none',
  'verify:not_here',
  'inspect:assigned',
  'inspect:none',
  // The erasure index (census, backfill, the erasure job). list-hosts answers a list, no outcome,
  // so its label is the status.
  'list-hosts:200',
  'index-host:indexed',
  'erase-user-index:erased'
]

export type Counts = Record<string, number>
// `prior` is the previous window; rules that compare against it never count as breaching "before".
export type Rule = {
  id: string
  describe: (now: Counts) => string
  breach: (c: Counts, t: Thresholds, prior?: Counts) => boolean
}

const quoted = (labels: string[]) => labels.map((l) => `'${l}'`).join(', ')

// The director's counts per window: its own query, so a failure here never stops the edge's rules.
// Per path: requests (every '<path>:<status>'), 401, 4xx (401 included) and 5xx; config problems
// (the director's and the front door director's); hosts held elsewhere or not held here.
export const DIRECTOR_SQL = (dataset: string, fromMin: number, toMin: number) => `
SELECT
${DIRECTOR_PATHS.flatMap((path) => [
  `sumIf(_sample_interval, blob1 = 'director' AND startsWith(blob2, '${path}:') AND blob2 NOT IN (${quoted(DIRECTOR_NON_STATUS_LABELS)})) AS director_${path},`,
  `sumIf(_sample_interval, blob1 = 'director' AND blob2 = '${path}:401') AS director_${path}_401,`,
  `sumIf(_sample_interval, blob1 = 'director' AND startsWith(blob2, '${path}:4')) AS director_${path}_4xx,`,
  `sumIf(_sample_interval, blob1 = 'director' AND startsWith(blob2, '${path}:5')) AS director_${path}_5xx,`
])
  .map((line) => `  ${line}`)
  .join('\n')}
  sumIf(_sample_interval, blob1 = 'director' AND startsWith(blob2, 'config:')) AS director_config_invalid,
  sumIf(_sample_interval, blob1 = 'front_door_director' AND startsWith(blob2, 'config:')) AS front_door_director_config_invalid,
  sumIf(_sample_interval, blob1 = 'director' AND blob2 = 'assign:elsewhere') AS director_assign_elsewhere,
  sumIf(_sample_interval, blob1 = 'director' AND blob2 = 'resolve:unassigned') AS director_resolve_unassigned
FROM ${dataset}
WHERE blob1 IN ('director', 'front_door_director') AND timestamp > NOW() - INTERVAL '${fromMin}' MINUTE AND timestamp <= NOW() - INTERVAL '${toMin}' MINUTE
FORMAT JSON`

// Counts per window, weighted by Analytics Engine sampling.
export const SQL = (dataset: string, fromMin: number, toMin: number) => `
SELECT
  sumIf(_sample_interval, blob1 = 'phone_open') AS phone_open,
  sumIf(_sample_interval, blob1 = 'control_active') AS control_active,
  sumIf(_sample_interval, blob1 = 'control_active' AND blob2 IN ('new', 'rebind')) AS reconnects,
  sumIf(_sample_interval, blob1 = 'refuse' AND endsWith(blob2, ':4401')) AS refuse_4401,
  sumIf(_sample_interval, blob1 = 'refuse' AND (endsWith(blob2, ':4429') OR endsWith(blob2, ':4503'))) AS refuse_busy,
  sumIf(_sample_interval, blob1 = 'refuse' AND blob2 = 'control:4409') AS refuse_control_4409,
  sumIf(_sample_interval, blob1 = 'control_close') AS control_close,
  sumIf(_sample_interval, blob1 = 'db_op') AS db_ops,
  sumIf(_sample_interval, blob1 = 'db_op' AND blob2 != 'ok') AS db_failures,
  sumIf(_sample_interval, blob1 = 'auth_expired_held' AND blob2 = 'held') AS auth_held,
  sumIf(_sample_interval, blob1 = 'auth_refresh' AND blob2 = 'keys_unavailable') AS refresh_keys_unavailable,
  sumIf(_sample_interval, blob1 = 'admin' AND blob2 NOT IN (${ADMIN_SUCCESS_LABELS.map((l) => `'${l}'`).join(', ')})) AS admin_failures,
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
// An assign for a host held elsewhere and a resolve for a host not held here are answered 503 too;
// each has its own count rule, so neither is counted as a failure here.
const directorNot5xx: Partial<Record<DirectorPath, string>> = {
  assign: 'director_assign_elsewhere',
  resolve: 'director_resolve_unassigned'
}
const director5xx = (c: Counts, path: DirectorPath) => {
  const own = directorNot5xx[path]
  return Math.max(0, (c[`director_${path}_5xx`] ?? 0) - (own ? (c[own] ?? 0) : 0))
}
const director401 = (c: Counts, path: DirectorPath) => c[`director_${path}_401`] ?? 0
const directorOther4xx = (c: Counts, path: DirectorPath) =>
  Math.max(0, (c[`director_${path}_4xx`] ?? 0) - director401(c, path))

type DirectorKind = '5xx' | '401' | '4xx'
const DIRECTOR_KINDS: Record<
  DirectorKind,
  {
    failing: (c: Counts, path: DirectorPath) => number
    minimum: (t: Thresholds) => number
    share: (t: Thresholds, path: DirectorPath) => number
    what: string
  }
> = {
  '5xx': {
    failing: director5xx,
    minimum: () => DIRECTOR_5XX_MIN,
    share: (t) => t.director5xxPct,
    what: '5xx'
  },
  '401': {
    failing: director401,
    minimum: () => DIRECTOR_401_MIN,
    share: (t, path) => t.director401Pct[path],
    what: '401'
  },
  '4xx': {
    failing: directorOther4xx,
    minimum: (t) => t.director4xxMin,
    share: (t) => t.director4xxPct,
    what: '4xx other than 401'
  }
}

function directorShareRule(path: DirectorPath, kind: DirectorKind): Rule {
  const { failing, minimum, share, what } = DIRECTOR_KINDS[kind]
  return {
    id: `director-${kind}-${path}`,
    breach: (c, t) =>
      directorRequests(c, path) >= t.directorMinVolume &&
      failing(c, path) >= minimum(t) &&
      pct(failing(c, path), directorRequests(c, path)) > share(t, path),
    describe: (c) =>
      `director /v1/${path} ${what} ${failing(c, path)} = ${pct(failing(c, path), directorRequests(c, path)).toFixed(1)}% of ${directorRequests(c, path)} requests in ${WINDOW_MIN} min`
  }
}

const configProblems = (c: Counts) =>
  (c.director_config_invalid ?? 0) + (c.front_door_director_config_invalid ?? 0)

const DIRECTOR_RULES: Rule[] = [
  {
    // A malformed DIRECTOR_* setting (director-config.ts) or FRONT_DOOR_DIRECTOR
    // (front-door-director.ts), recorded once per isolate that reads it: the endpoints are then off
    // (requests fall through to the relay's own routes: assign, resolve and regions answer 404) or a
    // feature (authOrigin, an alias, a front door route) is silently off. Never expected, so any one pages.
    id: 'director-config-invalid',
    breach: (c) => configProblems(c) > 0,
    describe: (c) =>
      `director config problems recorded in ${WINDOW_MIN} min: ${c.director_config_invalid ?? 0} edge director, ${c.front_door_director_config_invalid ?? 0} front door director (relay_edge_director_config_invalid / relay_edge_front_door_director_config_invalid in the edge's logs name them)`
  },
  // 5xx: the edge failed (host object unreachable, no relay keys, unavailable assignment). Clients
  // retry, but a path that keeps failing is a path to move back.
  ...DIRECTOR_PATHS.map((path) => directorShareRule(path, '5xx')),
  // 401: expired relay tokens (assign: the desktop refreshes and retries) and revoked or stale
  // resume tokens (resolve) are routine at a fair share, unlike a 4401 (auth-refusals pages at
  // 0.5%). Well above that, the edge is refusing good credentials (keys, verification).
  ...DIRECTOR_PATHS.map((path) => directorShareRule(path, '401')),
  // Every other 4xx (400, 403, 404, 413, 426, 429): malformed or mismatched requests and rate
  // limits, rare from shipped clients, so a small share means a contract or limiter problem.
  ...DIRECTOR_PATHS.map((path) => directorShareRule(path, '4xx')),
  {
    // An assign for a host whose row names another relay (host-relay/director-placement.ts): the desktop is
    // told to retry and keeps reaching a director that will not place it.
    id: 'director-assign-elsewhere',
    breach: (c, t) => (c.director_assign_elsewhere ?? 0) >= t.directorElsewhereMin,
    describe: (c) =>
      `${c.director_assign_elsewhere ?? 0} assigns for hosts held elsewhere in ${WINDOW_MIN} min`
  },
  {
    // A resolve for a host this edge does not hold (never placed, moved away, mid-move; director.ts):
    // phones are told to retry. Routine while hosts are still placed by the legacy director, so the
    // floor is generous; a flood means phones are polling for hosts the edge will not answer.
    id: 'director-resolve-unassigned',
    breach: (c, t) => (c.director_resolve_unassigned ?? 0) >= t.directorUnassignedMin,
    describe: (c) =>
      `${c.director_resolve_unassigned ?? 0} resolves for hosts not held here in ${WINDOW_MIN} min`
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
    describe: (c) =>
      `no director /v1/${path} requests in ${WINDOW_MIN} min while the edge saw ${hellos(c)} hellos`
  }))
]

export const RULES: Rule[] = [
  {
    // 4401 disables phone credentials; a spike means the edge is wrongly refusing good clients.
    id: 'auth-refusals',
    breach: (c, t) => hellos(c) >= t.minVolume && pct(c.refuse_4401, hellos(c)) > 0.5,
    describe: (c) =>
      `4401 refusals ${c.refuse_4401} = ${pct(c.refuse_4401, hellos(c)).toFixed(2)}% of hellos`
  },
  {
    id: 'busy-refusals',
    breach: (c, t) => hellos(c) >= t.minVolume && pct(c.refuse_busy, hellos(c)) > 5,
    describe: (c) =>
      `4429/4503 refusals ${c.refuse_busy} = ${pct(c.refuse_busy, hellos(c)).toFixed(1)}% of hellos`
  },
  {
    // Desktops refused for a stale assignment epoch. They retry every few seconds on the epoch they
    // hold, so a flood means assignments are changing under connected desktops, whose control then
    // cannot be renewed. Phones still connect meanwhile, so nothing else shows it.
    id: 'stale-epoch-refusals',
    breach: (c) => (c.refuse_control_4409 ?? 0) >= CONTROL_4409_MIN,
    describe: (c) => `desktop 4409 refusals ${c.refuse_control_4409 ?? 0} in ${WINDOW_MIN} min`
  },
  {
    id: 'database',
    breach: (c) => c.db_ops >= 20 && (pct(c.db_failures, c.db_ops) > 1 || c.db_p95_ms > 300),
    describe: (c) =>
      `database failures ${pct(c.db_failures, c.db_ops).toFixed(1)}% of ${c.db_ops} ops, p95 ${Math.round(c.db_p95_ms)} ms`
  },
  {
    // Mass drop: control closes jump to 3x the previous window.
    id: 'mass-drop',
    breach: (c, t, prior) =>
      prior !== undefined &&
      c.control_close >= t.minVolume &&
      c.control_close > 3 * Math.max(1, prior.control_close),
    describe: (c) =>
      `control closes ${c.control_close} in ${WINDOW_MIN} min, over 3x the previous window`
  },
  {
    // Mass drop with no close events (object reset or eviction drops sockets silently): the
    // desktops come back, so control hellos jump. Floor keeps a small cohort's noise quiet.
    id: 'reconnect-surge',
    breach: (c, t, prior) =>
      prior !== undefined &&
      (c.reconnects ?? 0) >= Math.max(3 * (prior.reconnects ?? 0), t.surgeMin),
    describe: (c) =>
      `control hellos ${c.reconnects ?? 0} in ${WINDOW_MIN} min, at least 3x the previous window`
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
    describe: (c) =>
      `4401 refusals ${c.refuse_4401} in ${WINDOW_MIN} min at low volume (${hellos(c)} hellos)`
  },
  {
    // Controls kept past their token's expiry because relay keys are unavailable (host-relay/control-liveness.ts):
    // the hold hides the outage from the 4401 rules until it runs out. Unjudged refreshes keep it
    // firing for the whole outage once new holds stop (each token is held once).
    id: 'auth-keys-unavailable',
    breach: (c) =>
      (c.auth_held ?? 0) >= AUTH_HELD_MIN ||
      (c.refresh_keys_unavailable ?? 0) >= KEYS_UNAVAILABLE_REFRESH_MIN,
    describe: (c) =>
      `${c.auth_held ?? 0} controls held past expiry for unavailable relay keys, ${c.refresh_keys_unavailable ?? 0} unjudged refreshes in ${WINDOW_MIN} min`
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
    breach: (c, t) =>
      (c.cf_errors ?? 0) > t.cfErrorsMin &&
      pct(c.cf_errors ?? 0, c.cf_invocations ?? 0) > t.cfErrorsPct,
    describe: (c) =>
      `Worker/Durable Object errors ${c.cf_errors} = ${pct(c.cf_errors ?? 0, c.cf_invocations ?? 0).toFixed(1)}% of ${c.cf_invocations} invocations in ${WINDOW_MIN} min`
  },
  ...DIRECTOR_RULES
]
