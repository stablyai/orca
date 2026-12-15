// Director calls through a front door: the shipped desktop and phone clients, with the director's
// hostname unreachable, retry at the front door they were last handed; the Worker answers from a
// real host object behind a trusted load balancer, read-only, and only for a host it holds.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { hashCredential } from '../../relay/src/credentials/credential-store'
import { INGRESS_HEADER } from '../../../packages/relay-contract/src/ingress-header'
import { requestRelayAssignment } from '../../../../src/main/runtime/mobile-cloud-relay/director/relay-http-client'
import { RelayAssignRateGate } from '../../../../src/main/runtime/mobile-cloud-relay/director/relay-assign-rate-gate'
import { resolveRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import { parseFrontDoorDirector } from '../src/front-door-director'
import { EDGE_URL, FRONT_DOOR_URL, baseEnv, hostNamespace, relaySigner, stubObjectGlobals, type RelaySigner } from './director-fixture'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}))
const { default: worker, HostRelay } = await import('../src/index')

// The desktop keeps authOrigin only under the director's host, so the front door sits beneath it.
const DIRECTOR_URL = 'https://relay.example'
const HOST = 'AbCdEfGhIjKlMnOp'
const USER = 'user-1'
const RESUME_TOKEN = 'R'.repeat(43)
const TOKEN = 't'.repeat(40)
const LB_VARS = { INGRESS_TOKENS: TOKEN, INGRESS_ORIGINS: FRONT_DOOR_URL, INGRESS_SOURCE_CIDRS: '34.96.0.0/20' }
// What the load balancer adds to every request it forwards.
const LB_HEADERS = { [INGRESS_HEADER]: `v1s lb ${FRONT_DOOR_URL} ${TOKEN}`, 'cf-connecting-ip': '34.96.3.9', 'x-topo-client-ip': '198.51.100.7', 'x-topo-client-country': 'CN' }
let signer: RelaySigner

beforeAll(async () => {
  stubObjectGlobals()
  signer = await relaySigner()
})

// The director's hostname never answers; the front door reaches the Worker through the load
// balancer; the edge's own hostname reaches it directly.
function edge(vars: Record<string, string> = { FRONT_DOOR_DIRECTOR: 'resolve,assign,auth-origin' }) {
  const env: Record<string, unknown> = { ...baseEnv(signer.jwks), ...LB_VARS, ...vars }
  const hosts = hostNamespace((ctx) => new HostRelay(ctx, env))
  env.HOST_RELAY = hosts.namespace
  const metrics: string[] = []
  env.METRICS = { writeDataPoint: ({ blobs }: { blobs: string[] }) => metrics.push(`${blobs[0]}:${blobs[1]}`) }
  const asked: string[] = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input))
    asked.push(url.origin)
    if (url.origin === DIRECTOR_URL) { throw new TypeError('fetch failed') }
    const viaLb = url.origin === FRONT_DOOR_URL
    const headers = { ...Object.fromEntries(new Headers(init?.headers)), ...(viaLb ? LB_HEADERS : { 'cf-connecting-ip': '203.0.113.1' }) }
    // The load balancer overrides Host to the edge's, so the Worker sees its own URL.
    return worker.fetch(new Request(`${EDGE_URL}${url.pathname}`, { ...init, headers }), env)
  }
  const store = () => hosts.namespace.get(HOST)['store']
  // The legacy director's push: the host is on this edge at its epoch.
  const push = (assignmentEpoch = 7, userId = USER, cellId = 'edge') => store().applyAssignment({ userId, relayHostId: HOST, cellId, assignmentEpoch })
  let clock = Date.now()
  const gate = new RelayAssignRateGate({ now: () => clock, sleep: async (ms) => { clock += ms } })
  // A request as a given hop sends it (headers in full), straight to the Worker.
  const raw = async (path: string, init: RequestInit, headers: Record<string, string>) => {
    const response = await worker.fetch(new Request(`${EDGE_URL}${path}`, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), ...headers } }), env)
    return { status: response.status, retryAfter: response.headers.get('retry-after'), body: await response.text() }
  }
  const object = () => hosts.namespace.get(HOST)
  return { fetch, asked, metrics, store, push, gate, raw, env, object }
}
type Edge = ReturnType<typeof edge>

const assign = async (e: Edge, fallbackOrigin: string | null = FRONT_DOOR_URL) =>
  requestRelayAssignment({ directorUrl: DIRECTOR_URL, relayToken: await signer.mint({ user: USER, host: HOST }), relayHostId: HOST, reconnect: true, fetch: e.fetch as typeof globalThis.fetch, assignRateGate: e.gate, fallbackOrigin: fallbackOrigin ?? undefined })

const endpoint = { v: 1, directorUrl: DIRECTOR_URL, cellUrl: FRONT_DOOR_URL, assignmentEpoch: 7, relayHostId: HOST, e2eeFraming: 2 } as const
const resolve = (e: Edge, resumeToken = RESUME_TOKEN, relay: typeof endpoint | { [K in keyof typeof endpoint]: (typeof endpoint)[K] | string } = endpoint) =>
  resolveRelayEndpoint({ relay: relay as typeof endpoint, resumeToken, fetchImpl: e.fetch })

async function pairPhone(e: Edge): Promise<void> {
  await e.store().database.query(
    `INSERT INTO relay_devices (user_id, relay_host_id, relay_device_id, current_hash, current_version, current_expires_at,
       grace_hash, grace_version, grace_expires_at, revoked_at, updated_at) VALUES (?, ?, 'phone-1', ?, 1, ?, NULL, NULL, NULL, NULL, ?)`,
    [USER, HOST, hashCredential(RESUME_TOKEN), Date.now() + 86_400_000, Date.now()]
  )
}

describe('FRONT_DOOR_DIRECTOR', () => {
  it('parses the known features only; anything else turns them all off', () => {
    expect([...parseFrontDoorDirector(' resolve, assign ').features]).toEqual(['resolve', 'assign'])
    expect(parseFrontDoorDirector(undefined)).toEqual({ features: new Set(), problems: [] })
    expect(parseFrontDoorDirector('resolve,place')).toEqual({ features: new Set(), problems: ['feature_unknown'] })
  })

  it('unset, malformed, or not through a trusted front door: the paths answer as before (404) and no object is read', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const vars of [{}, { FRONT_DOOR_DIRECTOR: 'resolve,everything' }]) {
      const e = edge(vars)
      await e.push()
      await pairPhone(e)
      await expect(assign(e)).rejects.toThrow('fetch failed')
      await expect(resolve(e)).rejects.toThrow('fetch failed')
    }
    expect(JSON.stringify(errors.mock.calls)).toContain('relay_edge_front_door_director_config_invalid')
    errors.mockRestore()
    // The edge's own hostname (no ingress hop) never answers them.
    const e = edge()
    await e.push()
    await pairPhone(e)
    await expect(assign(e, EDGE_URL)).rejects.toThrow('fetch failed')
    await expect(resolve(e, RESUME_TOKEN, { ...endpoint, cellUrl: EDGE_URL })).rejects.toThrow('fetch failed')
    expect(e.metrics.filter((m) => m.startsWith('front_door_director'))).toEqual([])
  })
})

describe('desktop: POST /v1/assign at the front door when the director is unreachable', () => {
  it('confirms the host\'s placement here at its epoch, naming the front door, with authOrigin for a front-door-auth ask', async () => {
    const e = edge()
    await e.push(7)
    expect(await assign(e)).toEqual({ v: 1, cellUrl: FRONT_DOOR_URL, assignmentEpoch: 7, lease: expect.any(String), authOrigin: FRONT_DOOR_URL })
    expect(e.asked).toEqual([DIRECTOR_URL, FRONT_DOOR_URL])
    // Read-only: the placement is unchanged.
    expect(e.store().assignment()).toEqual({ userId: USER, relayHostId: HOST, cellId: 'edge', assignmentEpoch: 7 })
    expect(e.metrics).toContain('front_door_director:assign:200')
  })

  it('without auth-origin the answer has no authOrigin', async () => {
    const e = edge({ FRONT_DOOR_DIRECTOR: 'assign' })
    await e.push(7)
    expect(await assign(e)).toEqual({ v: 1, cellUrl: FRONT_DOOR_URL, assignmentEpoch: 7, lease: expect.any(String) })
  })

  it('a host this edge does not hold now (never pushed, placed elsewhere, frozen, another account) keeps the director\'s error', async () => {
    const never = edge()
    await expect(assign(never)).rejects.toThrow('fetch failed')
    const elsewhere = edge()
    await elsewhere.push(7, USER, 'us-c1')
    await expect(assign(elsewhere)).rejects.toThrow('fetch failed')
    const other = edge()
    await other.push(7, 'user-2')
    await expect(assign(other)).rejects.toThrow('fetch failed')
    const frozen = edge()
    await frozen.push(7)
    frozen.store().freezeForExport()
    await expect(assign(frozen)).rejects.toThrow('fetch failed')
    expect(other.metrics).toContain('front_door_director:assign:404')
  })

  it('never asks the front door once the director answered, or without a fallback origin', async () => {
    const e = edge()
    await e.push(7)
    const answering = async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith(DIRECTOR_URL) ? new Response(null, { status: 503 }) : e.fetch(input, init)
    await expect(requestRelayAssignment({ directorUrl: DIRECTOR_URL, relayToken: await signer.mint({ user: USER, host: HOST }), relayHostId: HOST, fetch: answering as typeof globalThis.fetch, assignRateGate: e.gate, fallbackOrigin: FRONT_DOOR_URL })).rejects.toMatchObject({ statusCode: 503 })
    await expect(assign(e, null)).rejects.toThrow('fetch failed')
    expect(e.asked).toEqual([DIRECTOR_URL])
  })
})

describe('phone: POST /v1/resolve at the front door when the director is unreachable', () => {
  it('resolves a paired phone to the front door at the host\'s epoch', async () => {
    const e = edge()
    await e.push(9)
    await pairPhone(e)
    expect(await resolve(e)).toEqual({ ...endpoint, cellUrl: FRONT_DOOR_URL, assignmentEpoch: 9 })
    expect(e.asked).toEqual([DIRECTOR_URL, FRONT_DOOR_URL])
    expect(e.metrics).toContain('front_door_director:resolve:200')
  })

  it('an unknown token, or a host not held here, keeps the director\'s network error: never a credential verdict', async () => {
    const e = edge()
    await e.push(9)
    await pairPhone(e)
    const refused = await resolve(e, 'B'.repeat(43)).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(TypeError)
    expect(e.metrics).toContain('front_door_director:resolve:401')
    const empty = edge()
    expect(await resolve(empty).catch((error: unknown) => error)).toBeInstanceOf(TypeError)
    expect(empty.metrics).toContain('front_door_director:resolve:404')
  })

  it('a cell origin that is the director itself is not asked twice', async () => {
    const e = edge()
    await expect(resolve(e, RESUME_TOKEN, { ...endpoint, cellUrl: DIRECTOR_URL })).rejects.toThrow('fetch failed')
    expect(e.asked).toEqual([DIRECTOR_URL])
  })
})

describe('the front door paths refuse what the director refuses', () => {
  const assignInit = async (host = HOST, token?: string) => ({
    method: 'POST',
    headers: { authorization: `Bearer ${token ?? (await signer.mint({ user: USER, host }))}` },
    body: JSON.stringify({ v: 1, relayHostId: HOST })
  })

  it('a forged or wrong ingress token: refused from the load balancer ranges, direct (404) from anywhere else', async () => {
    const e = edge()
    await e.push(7)
    const forged = { ...LB_HEADERS, [INGRESS_HEADER]: `v1s lb ${FRONT_DOOR_URL} ${'x'.repeat(40)}` }
    expect((await e.raw('/v1/assign', await assignInit(), forged)).status).toBe(403)
    expect((await e.raw('/v1/assign', await assignInit(), { ...forged, 'cf-connecting-ip': '203.0.113.9' })).status).toBe(404)
    const otherOrigin = { ...LB_HEADERS, [INGRESS_HEADER]: `v1s lb https://other.example ${TOKEN}` }
    expect((await e.raw('/v1/resolve', { method: 'POST', body: '{}' }, otherOrigin)).status).toBe(403)
    expect(e.metrics.filter((m) => m.startsWith('front_door_director'))).toEqual([])
  })

  it('a token for another host is host_identity_mismatch; an expired one is invalid_token', async () => {
    const e = edge()
    await e.push(7)
    const mismatch = await e.raw('/v1/assign', await assignInit('ZZZZZZZZZZZZZZZZ'), LB_HEADERS)
    expect(mismatch).toMatchObject({ status: 403, body: JSON.stringify({ error: 'host_identity_mismatch' }) })
    const token = await signer.mint({ user: USER, host: HOST })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 10 * 60_000)
    try {
      expect(await e.raw('/v1/assign', await assignInit(HOST, token), LB_HEADERS)).toMatchObject({ status: 401, body: JSON.stringify({ error: 'invalid_token' }) })
    } finally {
      vi.useRealTimers()
    }
  })

  it('resolve is rate limited per client: 429 with Retry-After, which the phone honours', async () => {
    const e = edge()
    await e.push(9)
    await pairPhone(e)
    const keys: string[] = []
    e.env.PREAUTH_LIMITER = { limit: async ({ key }: { key: string }) => (keys.push(key), { success: false }) }
    expect(await resolve(e).catch((error: unknown) => error)).toMatchObject({ status: 429, retryAfterMs: 10_000 })
    expect(keys).toEqual(['resolve:198.51.100.7'])
  })
})

describe('the director stays authoritative for moves', () => {
  it('after a drain the front door confirms nothing until the director assigns the host again', async () => {
    const e = edge()
    await e.push(7)
    await pairPhone(e)
    expect((await e.object().adminDrain()).outcome).toBe('idle')
    await expect(assign(e)).rejects.toThrow('fetch failed')
    await expect(resolve(e)).rejects.toThrow('fetch failed')
    // Recorded apart from a host not held here, so a hold that never clears is visible.
    expect(e.metrics.filter((m) => m.startsWith('front_door_director'))).toEqual(['front_door_director:assign:held', 'front_door_director:resolve:held'])
    await e.object().adminAssign({ userId: USER, relayHostId: HOST, cellId: 'edge', assignmentEpoch: 8 })
    expect(await assign(e)).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 8 })
  })

  it('after an export it stays refused once the freeze runs out, until the director\'s next push', async () => {
    const e = edge()
    await e.push(7)
    expect((await e.object().adminExport()).outcome).toBe('exported')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 5 * 60_000)
    try {
      expect(e.store().frozen()).toBe(false)
      await expect(assign(e)).rejects.toThrow('fetch failed')
    } finally {
      vi.useRealTimers()
    }
    // A move away that the director abandons comes back as a push of the same placement.
    await e.object().adminAssign({ userId: USER, relayHostId: HOST, cellId: 'edge', assignmentEpoch: 7 })
    expect(await assign(e)).toMatchObject({ assignmentEpoch: 7 })
  })

  it('a drain of an object that holds no host gives it no storage', async () => {
    const e = edge()
    expect((await e.object().adminDrain()).outcome).toBe('idle')
    expect(await e.object()['ctx'].storage.get('frontDoorHold')).toBeUndefined()
  })

  it('an assignment that finds no hold writes nothing to clear it (steady state stays write-free)', async () => {
    const e = edge()
    await e.push(7)
    const storage = e.object()['ctx'].storage as { delete: (key: string) => Promise<boolean> }
    const deleted: string[] = []
    const realDelete = storage.delete
    storage.delete = async (key: string) => (deleted.push(key), realDelete(key))
    await e.object().adminAssign({ userId: USER, relayHostId: HOST, cellId: 'edge', assignmentEpoch: 8 })
    await e.object().directorAssign({ userId: USER, relayHostId: HOST, cellUrl: EDGE_URL })
    expect(deleted).toEqual([])
    await e.object().adminDrain()
    await e.object().adminAssign({ userId: USER, relayHostId: HOST, cellId: 'edge', assignmentEpoch: 9 })
    expect(deleted).toEqual(['frontDoorHold'])
  })
})
