// GET /health on the director's region probe hosts (<prefix>.<DIRECTOR_HOSTNAME>, and the same
// under each of DIRECTOR_HOSTNAME_ALIASES: the origins in the /v1/regions catalogs). Every probe
// host reaches the same Worker at the caller's nearest colo, so answering from the Worker alone
// would measure that colo for every region: a tie, and a coin flip for desktops without a cached
// region. Instead each region's probe makes one round trip to a fixed HostRelay object created in
// that region (its location hint), so the desktop measures its distance to where that region's
// hosts' objects live. The object holds no host data (the name has ':', which no relay host id can)
// and the call reads only its SQLite (SELECT 1), as the object health canary does. 200 {ok:true},
// or 503 on failure or after REGION_PROBE_TIMEOUT_MS (the desktop then treats the region as
// unreachable: no hint, never a wrong one). Bounded per source per colo by PREAUTH_LIMITER (429,
// its own 'probe:' key). Metric region_probe per answer.
import type { RelayRegion } from '../../../packages/relay-contract/src/relay-regions'
import { DIRECTOR_PROBE_PREFIXES, REGION_LOCATION_HINT, directorConfig } from './director-config'
import type { Env } from './env'
import { metric, requestPlace } from './metrics'
import { admitPreAuth } from './preauth'

// Under the desktop's own probe timeout (1.5 s), so a slow object reads as unreachable there too.
export const REGION_PROBE_TIMEOUT_MS = 1_200

export function regionProbeObject(region: RelayRegion): string {
  return `probe:${REGION_LOCATION_HINT[region]}`
}

// The region whose probe host this is, or null for any other hostname (or with the director off).
export function probeRegion(env: Env, hostname: string): RelayRegion | null {
  const config = directorConfig(env)
  if (!config) {
    return null
  }
  const host = hostname.toLowerCase()
  for (const directorHost of [config.hostname, ...config.aliases]) {
    for (const [region, prefix] of Object.entries(DIRECTOR_PROBE_PREFIXES) as [
      RelayRegion,
      string
    ][]) {
      if (host === `${prefix}.${directorHost}`) {
        return region
      }
    }
  }
  return null
}

async function regionObjectAnswers(env: Env, region: RelayRegion): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), REGION_PROBE_TIMEOUT_MS)
  })
  try {
    const id = env.HOST_RELAY.idFromName(regionProbeObject(region))
    const stub = env.HOST_RELAY.get(id, { locationHint: REGION_LOCATION_HINT[region] })
    const check = stub.healthCheck().then(
      (result) => result.ok === true,
      () => false
    )
    return await Promise.race([check, timeout])
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export async function regionProbeHealth(
  env: Env,
  request: Request,
  region: RelayRegion
): Promise<Response> {
  if (request.method !== 'GET') {
    return new Response(null, { status: 405 })
  }
  if (!(await admitPreAuth(env, request, 'probe'))) {
    return new Response(null, { status: 429 })
  }
  const startedAt = Date.now()
  const ok = await regionObjectAnswers(env, region)
  metric(
    env,
    'region_probe',
    Date.now() - startedAt,
    `${REGION_LOCATION_HINT[region]}:${ok ? 'ok' : 'fail'}`,
    [],
    '',
    requestPlace(request)
  )
  return Response.json({ ok }, { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } })
}
