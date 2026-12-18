// Unit checks for src/alerts.ts rules and edge-triggering, with a stubbed Analytics Engine.
//   npx tsx test/alerts.ts
import { evaluate } from '../src/alerts'
import { readFileSync, readdirSync } from 'node:fs'
import { DIRECTOR_NON_STATUS_LABELS, SQL, thresholds } from '../src/alerts-rules'

let pass = 0
let fail = 0
const check = (name: string, ok: boolean, detail = '') => {
  ok ? pass++ : fail++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`)
}

const base = { phone_open: 1000, control_active: 1000, refuse_4401: 0, refuse_busy: 0, control_close: 500, db_ops: 500, db_failures: 0, db_p95_ms: 40, events: 5000 }
const env = { ACCOUNT_ID: 'a', DATASET: 'd', ENVIRONMENT: 'test', AE_READ_TOKEN: 't', ALERT_WEBHOOK_URL: 'https://hook', MIN_VOLUME: '200' }

async function run(now: Partial<typeof base> & Record<string, number>, before: Partial<typeof base> & Record<string, number>, minute = 17, extraEnv: Record<string, string> = {}): Promise<{ fired: string[]; posts: string[] }> {
  const posts: string[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (url === env.ALERT_WEBHOOK_URL) {
      posts.push(JSON.parse(String(init.body)).text)
      return new Response('ok')
    }
    const sql = String(init.body)
    const row = sql.includes("INTERVAL '32' MINUTE") ? { ...base, ...before } : { ...base, ...now }
    return Response.json({ data: [sql.includes('db_p95_ms') && !sql.includes('sumIf') ? { db_p95_ms: row.db_p95_ms } : row] })
  }) as typeof fetch
  const fired = await evaluate({ ...env, ...extraEnv }, Date.UTC(2026, 10, 6, 10, minute))
  return { fired, posts }
}

let r = await run({}, {})
check('healthy: nothing fires', r.fired.length === 0, JSON.stringify(r.fired))
r = await run({ refuse_4401: 20 }, {})
check('4401 at 1% of hellos fires once', r.fired.length === 1 && r.fired[0].startsWith('FIRING auth-refusals') && r.posts.length === 1, r.fired.join())
r = await run({ refuse_4401: 20 }, { refuse_4401: 20 })
check('still breaching: quiet between hourly reminders', r.fired.length === 0)
r = await run({ refuse_4401: 20 }, { refuse_4401: 20 }, 2)
check('still breaching: hourly reminder', r.fired[0]?.startsWith('STILL FIRING auth-refusals') === true, r.fired.join())
r = await run({ phone_open: 50, control_active: 50, refuse_4401: 20 }, {})
check('low volume: share rules stay quiet, the low-volume 4401 count fires', r.fired.length === 1 && r.fired[0].startsWith('FIRING auth-refusals-low-volume'), r.fired.join())
r = await run({ db_failures: 10 }, {})
check('database failures 2% fires', r.fired.some((f) => f.includes('database')), r.fired.join())
r = await run({ db_p95_ms: 450 }, {})
check('database p95 450 ms fires', r.fired.some((f) => f.includes('database')), r.fired.join())
r = await run({ refuse_busy: 120 }, {})
check('4429/4503 at 6% fires', r.fired.some((f) => f.includes('busy-refusals')), r.fired.join())
r = await run({ control_close: 4000 }, {})
check('mass drop fires', r.fired.some((f) => f.includes('mass-drop')), r.fired.join())
check('held count reads only hold grants', SQL('d', 15, 0).includes("blob1 = 'auth_expired_held' AND blob2 = 'held'"))
r = await run({ auth_held: 150, refresh_keys_unavailable: 1200 }, {})
check('baseline unjudged refreshes and a few holds stay quiet', r.fired.length === 0, r.fired.join())
r = await run({ auth_held: 250, refresh_keys_unavailable: 300 }, {})
check('controls held for unavailable relay keys fire', r.fired.length === 1 && r.fired[0].includes('auth-keys-unavailable') && r.fired[0].includes('250') && r.fired[0].includes('300'), r.fired.join())
r = await run({ auth_held: 0, refresh_keys_unavailable: 2600 }, {})
check('unjudged refreshes alone fire', r.fired.length === 1 && r.fired[0].includes('auth-keys-unavailable'), r.fired.join())
r = await run({ events: 0, phone_open: 0, control_active: 0, control_close: 0, db_ops: 0 }, {})
check('silence after traffic fires', r.fired.some((f) => f.includes('silent')), r.fired.join())
r = await run({ events: 0, phone_open: 0, control_active: 0, control_close: 0, db_ops: 0 }, { events: 0, phone_open: 0, control_active: 0, control_close: 0, db_ops: 0 })
check('idle environment stays quiet', r.fired.length === 0, r.fired.join())
// ---------------- edge-native director ----------------
const sql = SQL('d', 15, 0)
check('director path counts leave out the host object\'s own assign records', sql.includes("blob1 = 'director' AND startsWith(blob2, 'assign:') AND blob2 NOT IN ('assign:elsewhere', 'assign:take_back')) AS director_assign,"))
check('director 5xx/4xx/config/elsewhere are counted', ['director_connect_5xx', 'director_resolve_4xx', "startsWith(blob2, 'config:')) AS director_config_invalid", "blob2 = 'assign:elsewhere') AS director_assign_elsewhere"].every((s) => sql.includes(s)))
// Every literal 'director' label under a path prefix is either a status or listed as not one, so a
// new label cannot silently inflate a path's request count.
const srcDir = new URL('../src/', import.meta.url)
const literals = readdirSync(srcDir).flatMap((f) => [...readFileSync(new URL(f, srcDir), 'utf8').matchAll(/'director', 1, '([a-z_]+:[a-z_0-9]+)'/g)].map((m) => m[1]))
const unlisted = literals.filter((l) => /^(regions|assign|resolve|connect):[a-z]/.test(l) && !DIRECTOR_NON_STATUS_LABELS.includes(l))
check('every non-status director label under a path is listed', literals.includes('assign:elsewhere') && unlisted.length === 0, unlisted.join())
check('director thresholds: defaults and overrides', (() => {
  const d = thresholds(env)
  const o = thresholds({ ...env, DIRECTOR_MIN_VOLUME: '50', DIRECTOR_4XX_PCT: '25', DIRECTOR_ROUTED_PATHS: ' Assign, typo ,resolve' })
  return d.directorMinVolume === 20 && d.director5xxPct === 2 && d.director4xxPct === 10 && d.directorElsewhereMin === 5 && d.directorRouted.length === 0 &&
    o.directorMinVolume === 50 && o.director4xxPct === 25 && o.directorRouted.join() === 'assign,resolve'
})())

r = await run({ director_config_invalid: 1 }, {})
check('one director config problem fires', r.fired.length === 1 && r.fired[0].startsWith('FIRING director-config-invalid: 1 director config'), r.fired.join())
r = await run({ director_assign: 400, director_assign_5xx: 20 }, {})
check('assign 5xx at 5% fires for that path only', r.fired.length === 1 && r.fired[0] === 'FIRING director-5xx-assign: director /v1/assign 5xx 20 = 5.0% of 400 requests in 15 min', r.fired.join())
r = await run({ director_resolve: 400, director_resolve_5xx: 6 }, {})
check('resolve 5xx at 1.5% stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_connect: 15, director_connect_5xx: 10 }, {})
check('5xx below the volume floor stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_regions: 100, director_regions_5xx: 4 }, {})
check('4 5xx (4%) under the count floor stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_assign: 400, director_assign_5xx: 30, director_assign_elsewhere: 30 }, {})
check('assigns held elsewhere are not counted as 5xx', r.fired.length === 1 && r.fired[0].startsWith('FIRING director-assign-elsewhere: 30 assigns'), r.fired.join())
r = await run({ director_assign_elsewhere: 4 }, {})
check('a few assigns held elsewhere stay quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_assign_elsewhere: 4 }, {}, 17, { DIRECTOR_ELSEWHERE_MIN: '1' })
check('DIRECTOR_ELSEWHERE_MIN lowers the elsewhere floor', r.fired.some((f) => f.includes('director-assign-elsewhere')), r.fired.join())
r = await run({ director_assign: 1000, director_assign_4xx: 80 }, {})
check('assign 4xx at 8% (expired tokens) stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_resolve: 1000, director_resolve_4xx: 150 }, {})
check('resolve 4xx at 15% fires', r.fired.length === 1 && r.fired[0].startsWith('FIRING director-4xx-resolve: director /v1/resolve 4xx 150 = 15.0%'), r.fired.join())
r = await run({ director_resolve: 1000, director_resolve_4xx: 150 }, {}, 17, { DIRECTOR_4XX_PCT: '20' })
check('DIRECTOR_4XX_PCT raises the 4xx share', r.fired.length === 0, r.fired.join())
r = await run({ director_connect: 50, director_connect_4xx: 9 }, {})
check('4xx under the count floor stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_assign: 0 }, { director_assign: 300 })
check('silent path not in DIRECTOR_ROUTED_PATHS stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_assign: 0 }, { director_assign: 300 }, 17, { DIRECTOR_ROUTED_PATHS: 'assign' })
check('routed path silent while the edge is live fires', r.fired.length === 1 && r.fired[0].startsWith('FIRING director-silent-assign: no director /v1/assign requests'), r.fired.join())
r = await run({ director_assign: 0 }, { director_assign: 10 }, 17, { DIRECTOR_ROUTED_PATHS: 'assign' })
check('routed path with too little prior traffic stays quiet', r.fired.length === 0, r.fired.join())
r = await run({ director_resolve: 0, events: 0, phone_open: 0, control_active: 0, control_close: 0, db_ops: 0 }, { director_resolve: 300 }, 17, { DIRECTOR_ROUTED_PATHS: 'resolve' })
check('whole edge silent: only the edge silent rule fires', r.fired.length === 1 && r.fired[0].startsWith('FIRING silent'), r.fired.join())

globalThis.fetch = (async (url: string) => (url === env.ALERT_WEBHOOK_URL ? new Response('ok') : new Response('no', { status: 403 }))) as typeof fetch
const broken = await evaluate(env, Date.UTC(2026, 10, 6, 10, 17))
check('unreadable metrics alert', broken[0]?.includes('cannot read metrics') === true, broken.join())
const unset = await evaluate({ ...env, AE_READ_TOKEN: '' }, 0)
check('no secrets: skip quietly', unset.length === 0)
console.log(`\n${pass}/${pass + fail} passed`)
process.exit(fail ? 1 : 0)
