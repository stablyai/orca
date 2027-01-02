// Relay edge Worker: stateless router. Control sockets live in the host's object; phone and host
// data sockets live in the host's pooled splice objects.
import { HostRelay } from './host-relay'
import { SpliceRelay } from './splice-relay'
import { UserHosts } from './user-hosts'
import { edgeConfig, type Env } from './env'
import { HOST_ID, readBearer, verifyRelayJwt } from './jwt'
import { SPLICE_SLOTS, makeConnId, parseConnId } from './splice-slot'
import { metric, requestPlace } from './metrics'
import { admitPreAuth, notOnEdge } from './preauth'
import { refusesPhoneFallback } from './phone-fallback-switch'
import { objectHealth } from './health'
import { probeRegion, regionProbeHealth } from './region-probe'
import { INGRESS_HEADER } from '../../../packages/relay-contract/src/ingress-header'
import { fromTokenSource, readIngress, type Ingress } from './ingress'
import { AssignBodySchema, DrainBodySchema, EraseBodySchema, ExportBodySchema, InspectBodySchema, USER_INDEX_ADMIN_OPS, UserlessExportBodySchema, VerifyBodySchema, verifyAdminRequest, type AdminOp, type UserIndexAdminOp } from './admin'
import { handleUserIndexAdmin } from './admin-user-index'
import { dialledHostname, directorConfig } from './director-config'
import { handleDirector, type DirectorContext } from './director'
import { frontDoorDirectorFeatures, frontDoorDirectorRoute, handleFrontDoorDirector } from './front-door-director'

export { HostRelay, SpliceRelay, UserHosts }

const INTERNAL_HEADERS = ['x-edge-claims', 'x-edge-origin', 'x-edge-kind', 'x-edge-conn-id', 'x-edge-place', INGRESS_HEADER, 'x-orca-client-ip', 'x-orca-client-country']

function reject(status: number, retryAfter?: number): Response {
  const headers = retryAfter === undefined ? undefined : { 'retry-after': String(retryAfter) }
  return new Response(null, { status, headers })
}

// Edge-native director endpoints (dark): only when DIRECTOR_HOSTNAME is set, valid, the backend is
// the object one, and the client dialled that hostname or one of DIRECTOR_HOSTNAME_ALIASES.
// Otherwise null and routing is unchanged.
function directorFor(env: Env, request: Request, ingress: Ingress | null): DirectorContext | null {
  if (!env.DIRECTOR_HOSTNAME) { return null }
  const config = directorConfig(env)
  if (!config || edgeConfig(env).backend !== 'object') { return null }
  const directorHost = dialledHostname(request, ingress)
  if (directorHost !== config.hostname && !config.aliases.includes(directorHost)) { return null }
  const cf = (request as Request & { cf?: { country?: string } }).cf
  return {
    config,
    directorHost,
    host: (relayHostId, locationHint) => {
      const id = env.HOST_RELAY.idFromName(relayHostId)
      return locationHint ? env.HOST_RELAY.get(id, { locationHint }) : env.HOST_RELAY.get(id)
    },
    verifyToken: (token) => verifyRelayJwt(env, token),
    admit: (kind) => admitPreAuth(env, request, kind, ingress),
    // Behind an ingress hop only its report counts (request.cf describes the hop, not the client).
    country: ingress ? ingress.country : cf?.country,
    record: (label) => metric(env, 'director', 1, label, [], '', requestPlace(request, ingress)),
    now: () => Date.now()
  }
}

function forward(
  env: Env,
  request: Request,
  ingress: Ingress | null,
  relayHostId: string,
  extra: Record<string, string>,
  target: 'host' | 'splice' = 'host',
  spliceObject = ''
): Promise<Response> {
  const headers = new Headers(request.headers)
  for (const name of INTERNAL_HEADERS) { headers.delete(name) }
  // The origin the client dialled: bound into the host proof transcript.
  headers.set('x-edge-origin', ingress?.origin ?? new URL(request.url).origin)
  headers.set('x-edge-place', requestPlace(request, ingress))
  for (const [name, value] of Object.entries(extra)) { headers.set(name, value) }
  const init = new Request(request.url, { method: 'GET', headers })
  if (target === 'splice') { return env.SPLICE_RELAY.get(env.SPLICE_RELAY.idFromName(spliceObject)).fetch(init) }
  return env.HOST_RELAY.get(env.HOST_RELAY.idFromName(relayHostId)).fetch(init)
}

// Director → edge (phase 2). 401 for any token problem; 400 for a body that fails its schema.
async function handleAdmin(env: Env, request: Request, op: AdminOp): Promise<Response> {
  const response = await handleAdminCall(env, request, op)
  let label = String(response.status)
  if (response.status === 200 || response.status === 409) {
    const outcome = ((await response.clone().json().catch(() => ({}))) as { outcome?: unknown }).outcome
    if (typeof outcome === 'string') { label = outcome }
  }
  metric(env, 'admin', 1, `${op}:${label}`, [], '', requestPlace(request))
  return response
}

const isUserIndexOp = (op: AdminOp): op is UserIndexAdminOp => USER_INDEX_ADMIN_OPS.includes(op)

async function handleAdminCall(env: Env, request: Request, op: AdminOp): Promise<Response> {
  if (request.method !== 'POST' || edgeConfig(env).backend !== 'object') { return reject(404) }
  const verified = await verifyAdminRequest(env, request, op)
  if (!verified) { return reject(401) }
  // Transitional (admin.ts): counts the director's calls still made without a jti.
  if (!verified.replay) { metric(env, 'admin_no_jti', 1, op, [], '', requestPlace(request)) }
  if (isUserIndexOp(op)) { return handleUserIndexAdmin(env, op, verified) }
  const { replay } = verified
  const host = (relayHostId: string) => env.HOST_RELAY.get(env.HOST_RELAY.idFromName(relayHostId))
  if (op === 'assign') {
    const body = AssignBodySchema.safeParse(verified.body)
    if (!body.success) { return reject(400) }
    try {
      const id = env.HOST_RELAY.idFromName(body.data.relayHostId)
      const stub = body.data.locationHint ? env.HOST_RELAY.get(id, { locationHint: body.data.locationHint }) : env.HOST_RELAY.get(id)
      const result = await stub.adminAssign(body.data, replay)
      const ok = result.outcome === 'applied' || result.outcome === 'unchanged'
      return Response.json(result, { status: ok ? 200 : 409 })
    } catch (error) {
      return Response.json({ error: (error as Error).message }, { status: 409 })
    }
  }
  if (op === 'export') {
    const body = ExportBodySchema.or(UserlessExportBodySchema).safeParse(verified.body)
    if (!body.success) { return reject(400) }
    const userId = 'userId' in body.data ? body.data.userId : undefined
    const result = await host(body.data.relayHostId).adminExport(replay, userId)
    return Response.json(result, { status: result.outcome === 'exported' ? 200 : 409 })
  }
  if (op === 'drain') {
    const body = DrainBodySchema.safeParse(verified.body)
    if (!body.success) { return reject(400) }
    const result = await host(body.data.relayHostId).adminDrain(replay)
    const refused = result.outcome === 'replay' || result.outcome === 'jti_full' || result.outcome === 'director_owned'
    return Response.json(result, { status: refused ? 409 : 200 })
  }
  if (op === 'verify') {
    const body = VerifyBodySchema.safeParse(verified.body)
    if (!body.success) { return reject(400) }
    // none and not_here are decisions (200); only a replayed or overflowing jti is 409.
    const result = await host(body.data.relayHostId).adminVerify(body.data, replay)
    return Response.json(result, { status: result.outcome === 'replay' || result.outcome === 'jti_full' ? 409 : 200 })
  }
  if (op === 'inspect') {
    const body = InspectBodySchema.safeParse(verified.body)
    if (!body.success) { return reject(400) }
    // none and assigned are answers (200); only a replayed or overflowing jti is 409.
    const result = await host(body.data.relayHostId).adminInspect(body.data, replay)
    return Response.json(result, { status: result.outcome === 'replay' || result.outcome === 'jti_full' ? 409 : 200 })
  }
  const body = EraseBodySchema.safeParse(verified.body)
  if (!body.success) { return reject(400) }
  const { outcome } = await host(body.data.relayHostId).adminErase(body.data.userId, replay)
  return Response.json({ outcome }, { status: outcome === 'erased' ? 200 : 409 })
}

// Spike/test only: 404 unless SPIKE_ADMIN (the resets) or SPIKE_DEBUG (the rest) is set.
async function handleSpike(env: Env, request: Request, ingress: Ingress | null, pathname: string): Promise<Response> {
  // Forces the object to reset (simulates eviction / runtime restart).
  const abort = pathname.match(/^\/__spike\/abort\/([^/]+)$/)
  if (abort && env.SPIKE_ADMIN === '1') {
    return forward(env, request, ingress, abort[1], { 'x-edge-kind': 'abort' })
  }
  const abortSplice = pathname.match(/^\/__spike\/abort-splice\/([^/]+)$/)
  if (abortSplice && env.SPIKE_ADMIN === '1') {
    const connId = decodeURIComponent(abortSplice[1])
    const parsed = parseConnId(connId)
    if (!parsed) { return reject(429) }
    // Resets the whole slot object: every splice currently in that slot.
    return forward(env, request, ingress, '', { 'x-edge-kind': 'abort', 'x-edge-conn-id': connId }, 'splice', parsed.object)
  }
  if (env.SPIKE_DEBUG === '1') {
    if (pathname === '/__spike/info') {
      const cf = (request as Request & { cf?: { colo?: string; country?: string } }).cf
      return Response.json({ colo: cf?.colo ?? 'local', country: cf?.country ?? null, version: env.EDGE_VERSION ?? 'dev', now: Date.now() })
    }
    // Per-operation database latency from this colo (fresh client per op, as the backend does).
    if (pathname === '/__spike/db' && env.HYPERDRIVE) {
      // Query strings are rejected above, so the count is fixed.
      const cf = (request as Request & { cf?: { colo?: string } }).cf
      const n = 6
      const { Client } = await import('pg')
      const ms: number[] = []
      for (let i = 0; i < n; i++) {
        const started = Date.now()
        const client = new Client({ connectionString: env.HYPERDRIVE.connectionString, connectionTimeoutMillis: 5000 })
        try {
          await client.connect()
          await client.query('SELECT 1')
          ms.push(Date.now() - started)
        } catch {
          ms.push(-1)
        } finally {
          await client.end().catch(() => {})
        }
      }
      return Response.json({ colo: cf?.colo ?? 'local', ms })
    }
    const info = pathname.match(/^\/__spike\/host\/([A-Za-z0-9_-]{16})$/)
    if (info) { return forward(env, request, ingress, info[1], { 'x-edge-kind': 'info' }) }
  }
  return reject(404)
}

const isWebSocketUpgrade = (request: Request) => request.headers.get('upgrade')?.toLowerCase() === 'websocket'

async function openControl(env: Env, request: Request, ingress: Ingress | null): Promise<Response> {
  if (!isWebSocketUpgrade(request)) { return reject(426) }
  const token = readBearer(request.headers.get('authorization'))
  const verified = token ? await verifyRelayJwt(env, token) : null
  if (!verified?.ok) {
    // No keys to judge the token (cold isolate, auth unreachable): 503, not 401. Shipped
    // desktops treat any refused upgrade the same (a network error, retried through the
    // director), so this changes no client behavior; it keeps an outage out of the 401s.
    if (verified?.reason === 'keys_unavailable') {
      metric(env, 'control_upgrade', 1, 'keys_unavailable', [], '', requestPlace(request, ingress))
      return reject(503, 5)
    }
    return reject(401)
  }
  return forward(env, request, ingress, verified.claims.relayHostId, {
    'x-edge-kind': 'control',
    'x-edge-claims': JSON.stringify(verified.claims)
  })
}

async function openPhone(env: Env, request: Request, ingress: Ingress | null, relayHostId: string): Promise<Response> {
  if (!(await admitPreAuth(env, request, 'phone', ingress))) { return reject(429) }
  if (!isWebSocketUpgrade(request)) { return reject(426) }
  // 429 for malformed ids matches the GCE cells.
  if (!HOST_ID.test(relayHostId)) { return reject(429) }
  if (await refusesPhoneFallback(env, request, ingress)) { return reject(403) }
  // The host object picks the least-busy slot of its splice pool, so concurrent phones land in
  // different objects (isolation) and reuse existing ones (no object creation per connect).
  const host = env.HOST_RELAY.get(env.HOST_RELAY.idFromName(relayHostId))
  const connId = await host
    .allocateConnId(relayHostId)
    .catch(() => makeConnId(relayHostId, Math.floor(Math.random() * SPLICE_SLOTS)))
  if (connId === null) {
    metric(env, 'not_on_edge', 1, '', [], '', requestPlace(request, ingress))
    return notOnEdge()
  }
  const parsed = parseConnId(connId)!
  return forward(env, request, ingress, relayHostId, { 'x-edge-kind': 'phone', 'x-edge-conn-id': connId }, 'splice', parsed.object)
}

async function openHostData(env: Env, request: Request, ingress: Ingress | null, rawConnId: string): Promise<Response> {
  if (!(await admitPreAuth(env, request, 'data', ingress))) { return reject(429) }
  if (!isWebSocketUpgrade(request)) { return reject(426) }
  const connId = decodeURIComponent(rawConnId)
  const parsed = parseConnId(connId)
  if (!parsed) { return reject(429) }
  return forward(env, request, ingress, parsed.relayHostId, { 'x-edge-kind': 'data', 'x-edge-conn-id': connId }, 'splice', parsed.object)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // Fails every request (500) on a misconfigured deploy rather than running with a wrong backend.
    edgeConfig(env)
    const url = new URL(request.url)
    if (url.pathname === '/health') {
      // The director's region probe hosts measure the distance to their region's objects.
      const region = probeRegion(env, url.hostname)
      if (region) { return regionProbeHealth(env, request, region) }
      return Response.json({ ok: true, connectionCapacityProtocol: 2 })
    }
    if (url.search) { return reject(400) }
    if (url.pathname === '/__health/object') { return objectHealth(env, request) }
    // Director admin calls are signature-authenticated and never go through a front door: matched
    // before the ingress rules, so an egress overlap with a front door's ranges cannot 403 them.
    const admin = url.pathname.match(/^\/__admin\/(assign|export|erase|drain|verify|inspect|list-hosts|index-host|erase-user-index)$/)
    if (admin) { return handleAdmin(env, request, admin[1] as AdminOp) }
    // A trusted ingress hop (ingress.ts) stands in for the Worker's own URL and the caller's address;
    // anything else, including a header that fails to verify, is treated as absent.
    const ingress = await readIngress(edgeConfig(env), request)
    if (!ingress && fromTokenSource(edgeConfig(env), request)) {
      // From a front door's egress ranges but not trusted (missing or wrong token, origin or client
      // address): refused, never keyed on the shared egress address as if it were a direct client.
      metric(env, 'ingress_rejected', 1, '', [], '', requestPlace(request))
      return reject(403)
    }
    if (!ingress && request.headers.has(INGRESS_HEADER)) { metric(env, 'ingress_refused', 1, '', [], '', requestPlace(request)) }
    const director = directorFor(env, request, ingress)
    if (director) { return handleDirector(request, url.pathname, director) }
    // Director calls through a trusted front door (dark unless FRONT_DOOR_DIRECTOR is set).
    if (ingress && env.FRONT_DOOR_DIRECTOR && edgeConfig(env).backend === 'object') {
      const features = frontDoorDirectorFeatures(env)
      const route = frontDoorDirectorRoute(features, request.method, url.pathname)
      if (route) {
        return handleFrontDoorDirector(request, route, {
          features,
          origin: ingress.origin,
          host: (relayHostId) => env.HOST_RELAY.get(env.HOST_RELAY.idFromName(relayHostId)),
          verifyToken: (token) => verifyRelayJwt(env, token),
          admit: (kind) => admitPreAuth(env, request, kind, ingress),
          record: (label) => metric(env, 'front_door_director', 1, label, [], '', requestPlace(request, ingress)),
          now: () => Date.now()
        })
      }
    }
    if (url.pathname.startsWith('/__spike/')) { return handleSpike(env, request, ingress, url.pathname) }
    if (url.pathname === '/v1/host/control') { return openControl(env, request, ingress) }
    const phone = url.pathname.match(/^\/v1\/connect\/([^/]+)$/)
    if (phone) { return openPhone(env, request, ingress, phone[1]) }
    const data = url.pathname.match(/^\/v1\/host\/data\/([^/]+)$/)
    if (data) { return openHostData(env, request, ingress, data[1]) }
    return reject(404)
  }
} satisfies ExportedHandler<Env>
