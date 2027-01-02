// Unit checks for src/alerts.ts rules and edge-triggering, with a stubbed Analytics Engine.
//   npx tsx test/alerts.ts (also part of npm test)
import { evaluate } from '../src/alerts'
import { readFileSync, readdirSync } from 'node:fs'
import { DIRECTOR_NON_STATUS_LABELS, DIRECTOR_SQL, SQL, thresholds } from '../src/alerts-rules'

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = '') => {
  if (ok) {
    pass++
  } else {
    fail++
  }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`)
}

const base = {
  phone_open: 1000,
  control_active: 1000,
  refuse_4401: 0,
  refuse_busy: 0,
  control_close: 500,
  db_ops: 500,
  db_failures: 0,
  db_p95_ms: 40,
  events: 5000
}
const env = {
  ACCOUNT_ID: 'a',
  DATASET: 'd',
  ENVIRONMENT: 'test',
  AE_READ_TOKEN: 't',
  ALERT_WEBHOOK_URL: 'https://hook',
  MIN_VOLUME: '200'
}

async function run(
  now: Partial<typeof base> & Record<string, number>,
  before: Partial<typeof base> & Record<string, number>,
  minute = 17,
  extraEnv: Record<string, string> = {},
  directorStatus = 200
): Promise<{ fired: string[]; posts: string[] }> {
  const posts: string[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (url === env.ALERT_WEBHOOK_URL) {
      posts.push(JSON.parse(String(init.body)).text)
      return new Response('ok')
    }
    const sql = String(init.body)
    if (sql.includes("blob1 IN ('director', 'front_door_director')") && directorStatus !== 200) {
      return new Response('no', { status: directorStatus })
    }
    const row = sql.includes("INTERVAL '32' MINUTE") ? { ...base, ...before } : { ...base, ...now }
    if (sql.includes('db_p95_ms') && !sql.includes('sumIf')) {
      return Response.json({ data: [{ db_p95_ms: row.db_p95_ms }] })
    }
    // Each query answers only its own columns.
    const director = sql.includes("blob1 IN ('director', 'front_door_director')")
    const own = Object.entries(row).filter(
      ([k]) => /^(director|front_door_director)_/.test(k) === director
    )
    return Response.json({ data: [Object.fromEntries(own)] })
  }) as typeof fetch
  const fired = await evaluate({ ...env, ...extraEnv }, Date.UTC(2026, 10, 6, 10, minute))
  return { fired, posts }
}

let r = await run({}, {})
check('healthy: nothing fires', r.fired.length === 0, JSON.stringify(r.fired))
r = await run({ refuse_4401: 20 }, {})
check(
  '4401 at 1% of hellos fires once',
  r.fired.length === 1 && r.fired[0].startsWith('FIRING auth-refusals') && r.posts.length === 1,
  r.fired.join()
)
r = await run({ refuse_4401: 20 }, { refuse_4401: 20 })
check('still breaching: quiet between hourly reminders', r.fired.length === 0)
r = await run({ refuse_4401: 20 }, { refuse_4401: 20 }, 2)
check(
  'still breaching: hourly reminder',
  r.fired[0]?.startsWith('STILL FIRING auth-refusals') === true,
  r.fired.join()
)
r = await run({ phone_open: 50, control_active: 50, refuse_4401: 20 }, {})
check(
  'low volume: share rules stay quiet, the low-volume 4401 count fires',
  r.fired.length === 1 && r.fired[0].startsWith('FIRING auth-refusals-low-volume'),
  r.fired.join()
)
r = await run({ db_failures: 10 }, {})
check(
  'database failures 2% fires',
  r.fired.some((f) => f.includes('database')),
  r.fired.join()
)
r = await run({ db_p95_ms: 450 }, {})
check(
  'database p95 450 ms fires',
  r.fired.some((f) => f.includes('database')),
  r.fired.join()
)
r = await run({ refuse_busy: 120 }, {})
check(
  '4429/4503 at 6% fires',
  r.fired.some((f) => f.includes('busy-refusals')),
  r.fired.join()
)
r = await run({ refuse_control_4409: 100 }, {})
check('routine desktop 4409s stay quiet', r.fired.length === 0, r.fired.join())
r = await run({ refuse_control_4409: 600 }, {})
check(
  'a flood of desktop 4409s fires',
  r.fired.length === 1 && r.fired[0].startsWith('FIRING stale-epoch-refusals'),
  r.fired.join()
)
check(
  'the 4409 count reads desktops only',
  SQL('d', 15, 0).includes("blob2 = 'control:4409') AS refuse_control_4409")
)
r = await run({ control_close: 4000 }, {})
check(
  'mass drop fires',
  r.fired.some((f) => f.includes('mass-drop')),
  r.fired.join()
)
check(
  'held count reads only hold grants',
  SQL('d', 15, 0).includes("blob1 = 'auth_expired_held' AND blob2 = 'held'")
)
r = await run({ auth_held: 150, refresh_keys_unavailable: 1200 }, {})
check(
  'baseline unjudged refreshes and a few holds stay quiet',
  r.fired.length === 0,
  r.fired.join()
)
r = await run({ auth_held: 250, refresh_keys_unavailable: 300 }, {})
check(
  'controls held for unavailable relay keys fire',
  r.fired.length === 1 &&
    r.fired[0].includes('auth-keys-unavailable') &&
    r.fired[0].includes('250') &&
    r.fired[0].includes('300'),
  r.fired.join()
)
r = await run({ auth_held: 0, refresh_keys_unavailable: 2600 }, {})
check(
  'unjudged refreshes alone fire',
  r.fired.length === 1 && r.fired[0].includes('auth-keys-unavailable'),
  r.fired.join()
)
r = await run({ events: 0, phone_open: 0, control_active: 0, control_close: 0, db_ops: 0 }, {})
check(
  'silence after traffic fires',
  r.fired.some((f) => f.includes('silent')),
  r.fired.join()
)
r = await run(
  { events: 0, phone_open: 0, control_active: 0, control_close: 0, db_ops: 0 },
  { events: 0, phone_open: 0, control_active: 0, control_close: 0, db_ops: 0 }
)
check('idle environment stays quiet', r.fired.length === 0, r.fired.join())
// ---------------- edge-native director ----------------
const sql = DIRECTOR_SQL('d', 15, 0)
check(
  'the edge query reads no director counts (they are their own query)',
  !SQL('d', 15, 0).includes('director')
)
check(
  'director path counts leave out the non-status records',
  sql.includes(
    "blob1 = 'director' AND startsWith(blob2, 'assign:') AND blob2 NOT IN ('assign:elsewhere', 'assign:owner_claim', 'assign:take_back', 'resolve:unassigned')) AS director_assign,"
  )
)
check(
  'director 401/4xx/5xx/config/elsewhere/unassigned are counted',
  [
    "blob2 = 'resolve:401') AS director_resolve_401",
    'director_connect_5xx',
    'director_resolve_4xx',
    "blob1 = 'front_door_director' AND startsWith(blob2, 'config:')) AS front_door_director_config_invalid",
    "blob2 = 'assign:elsewhere') AS director_assign_elsewhere",
    "blob2 = 'resolve:unassigned') AS director_resolve_unassigned"
  ].every((s) => sql.includes(s))
)
// Every literal label under a path prefix recorded on the 'director' metric (metric(env, 'director',
// ...) or a director context's record(...)) is either a status or listed as not one, so a new label
// cannot silently inflate a path's request count. The front door director records its own metric.
const srcDir = new URL('../src/', import.meta.url)
const literals = readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts'))
  .flatMap((f) => {
    const text = readFileSync(new URL(f, srcDir), 'utf8')
    const pattern =
      f === 'front-door-director.ts'
        ? /'director', 1, '([a-z_]+:[a-z_0-9]+)'/g
        : /(?:'director', 1, |record\()'([a-z_]+:[a-z_0-9]+)'/g
    return [...text.matchAll(pattern)].map((m) => m[1])
  })
const unlisted = literals.filter(
  (l) =>
    /^(regions|assign|resolve|connect):[a-z]/.test(l) && !DIRECTOR_NON_STATUS_LABELS.includes(l)
)
check(
  'every non-status director label under a path is listed',
  literals.includes('assign:elsewhere') &&
    literals.includes('resolve:unassigned') &&
    unlisted.length === 0,
  unlisted.join()
)
check(
  'director thresholds: defaults, overrides and clamps',
  (() => {
    const d = thresholds(env)
    const o = thresholds({
      ...env,
      DIRECTOR_MIN_VOLUME: '50',
      DIRECTOR_401_PCT_RESOLVE: '60',
      DIRECTOR_4XX_PCT: '5',
      DIRECTOR_4XX_MIN: '3',
      DIRECTOR_ELSEWHERE_MIN: '0',
      DIRECTOR_UNASSIGNED_MIN: '0',
      DIRECTOR_ROUTED_PATHS: ' Assign, typo ,resolve'
    })
    return (
      d.directorMinVolume === 20 &&
      d.director5xxPct === 2 &&
      d.director4xxPct === 2 &&
      d.director4xxMin === 10 &&
      d.director401Pct.assign === 25 &&
      d.director401Pct.resolve === 40 &&
      d.director401Pct.regions === 25 &&
      d.director401Pct.connect === 25 &&
      d.directorElsewhereMin === 5 &&
      d.directorUnassignedMin === 200 &&
      d.directorRouted.length === 0 &&
      o.directorMinVolume === 50 &&
      o.director401Pct.resolve === 60 &&
      o.director401Pct.assign === 25 &&
      o.director4xxPct === 5 &&
      o.director4xxMin === 3 &&
      o.directorElsewhereMin === 1 &&
      o.directorUnassignedMin === 1 &&
      o.directorRouted.join() === 'assign,resolve'
    )
  })()
)

r = await run({ director_config_invalid: 1 }, {})
check(
  'one director config problem fires',
  r.fired.length === 1 &&
    r.fired[0].startsWith(
      'FIRING director-config-invalid: director config problems recorded in 15 min: 1 edge director, 0 front door'
    ),
  r.fired.join()
)
r = await run({ front_door_director_config_invalid: 2 }, {})
check(
  'a front door director config problem fires',
  r.fired.length === 1 &&
    r.fired[0].includes('director-config-invalid') &&
    r.fired[0].includes('2 front door director'),
  r.fired.join()
)
r = await run({ director_assign: 400, director_assign_5xx: 20 }, {})
check(
  'assign 5xx at 5% fires for that path only',
  r.fired.length === 1 &&
    r.fired[0] ===
      'FIRING director-5xx-assign: director /v1/assign 5xx 20 = 5.0% of 400 requests in 15 min',
  r.fired.join()
)
r = await run({ director_resolve: 400, director_resolve_5xx: 6 }, {})
check('resolve 5xx at 1.5% stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_connect: 15, director_connect_5xx: 10 }, {})
check('5xx below the volume floor stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_regions: 100, director_regions_5xx: 4 }, {})
check('4 5xx (4%) under the count floor stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_assign: 400, director_assign_5xx: 30, director_assign_elsewhere: 30 }, {})
check(
  'assigns held elsewhere are not counted as 5xx',
  r.fired.length === 1 && r.fired[0].startsWith('FIRING director-assign-elsewhere: 30 assigns'),
  r.fired.join()
)
r = await run({ director_assign_elsewhere: 4 }, {})
check('a few assigns held elsewhere stay quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_assign_elsewhere: 4 }, {}, 17, { DIRECTOR_ELSEWHERE_MIN: '1' })
check(
  'DIRECTOR_ELSEWHERE_MIN lowers the elsewhere floor',
  r.fired.some((f) => f.includes('director-assign-elsewhere')),
  r.fired.join()
)
r = await run(
  { director_resolve: 1000, director_resolve_5xx: 150, director_resolve_unassigned: 150 },
  {}
)
check(
  'resolves for unheld hosts below the floor: neither 5xx nor unassigned fires',
  r.fired.length === 0,
  r.fired.join()
)
r = await run(
  { director_resolve: 1000, director_resolve_5xx: 260, director_resolve_unassigned: 250 },
  {}
)
check(
  'resolves for unheld hosts at the floor fire their own rule only',
  r.fired.length === 1 && r.fired[0].startsWith('FIRING director-resolve-unassigned: 250 resolves'),
  r.fired.join()
)
r = await run({ director_assign: 1000, director_assign_401: 200, director_assign_4xx: 200 }, {})
check('assign 401 at 20% (expired tokens) stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_assign: 1000, director_assign_401: 300, director_assign_4xx: 300 }, {})
check(
  'assign 401 at 30% fires, not as other 4xx',
  r.fired.length === 1 &&
    r.fired[0].startsWith('FIRING director-401-assign: director /v1/assign 401 300 = 30.0%'),
  r.fired.join()
)
r = await run({ director_resolve: 1000, director_resolve_401: 300, director_resolve_4xx: 300 }, {})
check('resolve 401 at 30% stays quiet (its threshold is 40%)', r.fired.length === 0, r.fired.join())
r = await run(
  { director_resolve: 1000, director_resolve_401: 300, director_resolve_4xx: 300 },
  {},
  17,
  { DIRECTOR_401_PCT_RESOLVE: '20' }
)
check(
  'DIRECTOR_401_PCT_RESOLVE lowers the resolve 401 share',
  r.fired.length === 1 && r.fired[0].includes('director-401-resolve'),
  r.fired.join()
)
r = await run({ director_resolve: 1000, director_resolve_401: 300, director_resolve_4xx: 330 }, {})
check(
  'other 4xx at 3% fires apart from the 401s',
  r.fired.length === 1 &&
    r.fired[0].startsWith(
      'FIRING director-4xx-resolve: director /v1/resolve 4xx other than 401 30 = 3.0%'
    ),
  r.fired.join()
)
r = await run({ director_connect: 1000, director_connect_4xx: 15 }, {})
check('other 4xx at 1.5% stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_connect: 300, director_connect_4xx: 9 }, {})
check('other 4xx under the count floor stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_connect: 300, director_connect_4xx: 9 }, {}, 17, { DIRECTOR_4XX_MIN: '5' })
check(
  'DIRECTOR_4XX_MIN lowers the other 4xx floor',
  r.fired.length === 1 && r.fired[0].includes('director-4xx-connect'),
  r.fired.join()
)
r = await run({ director_assign: 0 }, { director_assign: 300 })
check('silent path not in DIRECTOR_ROUTED_PATHS stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_assign: 0 }, { director_assign: 300 }, 17, {
  DIRECTOR_ROUTED_PATHS: 'assign'
})
check(
  'routed path silent while the edge is live fires',
  r.fired.length === 1 &&
    r.fired[0].startsWith('FIRING director-silent-assign: no director /v1/assign requests'),
  r.fired.join()
)
r = await run({ director_assign: 0 }, { director_assign: 10 }, 17, {
  DIRECTOR_ROUTED_PATHS: 'assign'
})
check('routed path with too little prior traffic stays quiet', r.fired.length === 0, r.fired.join())
r = await run(
  { director_resolve: 0, events: 0, phone_open: 0, control_active: 0, control_close: 0, db_ops: 0 },
  { director_resolve: 300 },
  17,
  { DIRECTOR_ROUTED_PATHS: 'resolve' }
)
check(
  'whole edge silent: only the edge silent rule fires',
  r.fired.length === 1 && r.fired[0].startsWith('FIRING silent'),
  r.fired.join()
)
r = await run({ refuse_4401: 20, director_config_invalid: 1 }, {}, 17, {}, 400)
check(
  'director query rejected: the edge rules still run, the failure is not posted between hours',
  r.fired.length === 1 && r.fired[0].startsWith('FIRING auth-refusals'),
  r.fired.join()
)
r = await run({ refuse_4401: 20, director_config_invalid: 1 }, {}, 2, {}, 400)
check(
  'director query rejected: posted hourly',
  r.fired.length === 2 &&
    r.fired.includes('alerts cannot read director metrics: analytics query failed: 400') &&
    r.fired.some((f) => f.startsWith('FIRING auth-refusals')) &&
    r.posts.length === 2,
  r.fired.join()
)

globalThis.fetch = (async (url: string) =>
  url === env.ALERT_WEBHOOK_URL
    ? new Response('ok')
    : new Response('no', { status: 403 })) as typeof fetch
const broken = await evaluate(env, Date.UTC(2026, 10, 6, 10, 17))
check(
  'unreadable metrics alert',
  broken[0]?.includes('cannot read metrics') === true,
  broken.join()
)
const unset = await evaluate({ ...env, AE_READ_TOKEN: '' }, 0)
check('no secrets: skip quietly', unset.length === 0)
console.log(`\n${pass}/${pass + fail} passed`)
process.exit(fail ? 1 : 0)
