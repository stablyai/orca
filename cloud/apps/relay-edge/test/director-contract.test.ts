// Contract replay: the shipped desktop and phone clients (their own request builders and strict
// response parsers, imported from the app sources) against the Worker's edge-native director
// answers, end to end through the router and a real host object.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { RelayCredentialStore, hashCredential } from '../../relay/src/credentials/credential-store'
import { AssignmentResponseSchema, ResolveResponseSchema } from '../../../packages/relay-contract/src/director-messages'
import { RelayHttpError, requestRelayAssignment } from '../../../../src/main/runtime/mobile-cloud-relay/director/relay-http-client'
import { RelayAssignRateGate } from '../../../../src/main/runtime/mobile-cloud-relay/director/relay-assign-rate-gate'
import { fetchRelayRegionCatalog } from '../../../../src/main/runtime/mobile-cloud-relay/region-selection/relay-region-catalog-fetch'
import { resolveRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import { RelayDirectorMoveNotNewerError, resolvePairingInviteThroughDirector } from '../../../../mobile/src/pairing/mobile-relay-invite-director'
import { ALIAS_HOST, DIRECTOR_URL, DIRECTOR_VARS, EDGE_URL, FRONT_DOOR_URL, baseEnv, hostNamespace, phoneSocketFactory, relaySigner, stubObjectGlobals, stubUpgradeGlobals, type RelaySigner } from './director-fixture'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}))
const { default: worker, HostRelay } = await import('../src/index')

const HOST = 'AbCdEfGhIjKlMnOp'
const USER = 'user-1'
const RESUME_TOKEN = 'R'.repeat(43)
let signer: RelaySigner

beforeAll(async () => {
  stubObjectGlobals()
  stubUpgradeGlobals()
  signer = await relaySigner()
})

// One Worker environment with real host objects; `fetchFrom(country)` is what a client's fetch
// reaches from that country (the platform's request.cf.country).
function director(vars: Record<string, string> = {}) {
  const env: Record<string, unknown> = { ...baseEnv(signer.jwks), ...DIRECTOR_VARS, ...vars }
  const hosts = hostNamespace((ctx) => new HostRelay(ctx, env))
  env.HOST_RELAY = hosts.namespace
  const bodies: (string | null)[] = []
  const fetchFrom = (country?: string) => async (input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(typeof init?.body === 'string' ? init.body : null)
    return worker.fetch(Object.assign(new Request(input, init), country ? { cf: { country } } : {}), env)
  }
  const store = () => hosts.namespace.get(HOST)['store']
  const credentials = () => new RelayCredentialStore(store().database)
  // The desktop's own pacing between asks, on a virtual clock so tests do not wait it out.
  let clock = Date.now()
  const gate = new RelayAssignRateGate({ now: () => clock, sleep: async (ms) => { clock += ms } })
  return { hosts, fetch: fetchFrom(), fetchFrom, bodies, store, credentials, gate }
}
type Director = ReturnType<typeof director>

const assign = async (d: Director, extra: Partial<Parameters<typeof requestRelayAssignment>[0]> = {}) =>
  requestRelayAssignment({ directorUrl: DIRECTOR_URL, relayToken: await signer.mint({ user: USER, host: HOST }), relayHostId: HOST, fetch: d.fetch, assignRateGate: d.gate, ...extra })

async function pairPhone(d: Director): Promise<void> {
  await d.store().database.query(
    `INSERT INTO relay_devices (user_id, relay_host_id, relay_device_id, current_hash, current_version, current_expires_at,
       grace_hash, grace_version, grace_expires_at, revoked_at, updated_at) VALUES (?, ?, 'phone-1', ?, 1, ?, NULL, NULL, NULL, NULL, ?)`,
    [USER, HOST, hashCredential(RESUME_TOKEN), Date.now() + 86_400_000, Date.now()]
  )
}

describe('desktop: POST /v1/assign through the shipped client', () => {
  it('parses the answer with its strict schema: the contract keys only, no regionCorrection', async () => {
    const d = director()
    const assignment = await assign(d)
    expect(assignment).toEqual({ v: 1, cellUrl: EDGE_URL, assignmentEpoch: 1, lease: expect.any(String) })
    expect(assignment.lease.length).toBeLessThanOrEqual(8 * 1024)
    const token = await signer.mint({ user: USER, host: HOST })
    const raw = await (await d.fetch(`${DIRECTOR_URL}/v1/assign`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ v: 1, relayHostId: HOST }) })).json()
    expect(Object.keys(raw).sort()).toEqual(['assignmentEpoch', 'cellUrl', 'lease', 'v'])
    expect(AssignmentResponseSchema.parse(raw)).toEqual(raw)
  })

  it('accepts and ignores a region correction report and takes the region preference as a location hint (one request)', async () => {
    const d = director()
    const report = { v: 1, action: 'report', generation: 3, assignmentEpoch: 1, policyVersion: 1, outcome: 'conclusive', measurements: { 'us-central1': 200, 'asia-east2': 40 } } as const
    const assignment = await assign(d, { preferredRegion: 'asia-east2', reconnect: true, regionCorrection: report })
    expect(assignment).toEqual({ v: 1, cellUrl: EDGE_URL, assignmentEpoch: 1, lease: expect.any(String) })
    // Sent once: no 400, so no compatibility retry without the field.
    expect(d.bodies.map((b) => JSON.parse(b ?? '{}'))).toEqual([{ v: 1, relayHostId: HOST, regionCorrection: report, preferredRegion: 'asia-east2', reconnect: true }])
    expect(d.hosts.hints.get(HOST)).toBe('apac')
  })

  it('places a front-door host in apac whatever region its probes preferred', async () => {
    const d = director()
    expect(await assign(d, { fetch: d.fetchFrom('CN'), preferredRegion: 'us-central1' })).toMatchObject({ cellUrl: FRONT_DOOR_URL })
    expect(d.hosts.hints.get(HOST)).toBe('apac')
  })

  it('places a front-door host in apac when its probes were inconclusive', async () => {
    const d = director()
    expect(await assign(d, { fetch: d.fetchFrom('CN') })).toMatchObject({ cellUrl: FRONT_DOOR_URL })
    expect(d.hosts.hints.get(HOST)).toBe('apac')
  })

  it('keeps the epoch across asks and bumps it when the caller country moves the host to the front door', async () => {
    const d = director()
    expect((await assign(d)).assignmentEpoch).toBe(1)
    expect((await assign(d)).assignmentEpoch).toBe(1)
    expect(await assign(d, { fetch: d.fetchFrom('CN') })).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 2 })
    expect(await assign(d, { fetch: d.fetchFrom('CN') })).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 2 })
    expect(await assign(d, { fetch: d.fetchFrom('US') })).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 3 })
  })

  it('only a reconnect without a region correction may switch the URL of a connected host', async () => {
    const d = director()
    await assign(d)
    const asks = vi.spyOn(d.hosts.namespace.get(HOST), 'directorAssign')
    const issue = { v: 1, action: 'issue-window' } as const
    await assign(d, { reconnect: true, regionCorrection: issue })
    await assign(d, { reconnect: true })
    await assign(d)
    expect(asks.mock.calls.map(([ask]) => ask.switchable)).toEqual([false, true, false])
  })

  it('refusals carry the statuses and Retry-After the client acts on', async () => {
    const d = director()
    const status = async (relayToken: string) => (await requestRelayAssignment({ directorUrl: DIRECTOR_URL, relayToken, relayHostId: HOST, fetch: d.fetch, assignRateGate: d.gate }).catch((e: unknown) => e))
    expect(await status('not-a-jwt')).toMatchObject({ statusCode: 401 })
    expect(await status(await signer.mint({ user: USER, host: 'ZZZZZZZZZZZZZZZZ' }))).toMatchObject({ statusCode: 403 })
    await d.store().applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'us-c1', assignmentEpoch: 9 })
    const elsewhere = await assign(d).catch((e: unknown) => e)
    expect(elsewhere).toBeInstanceOf(RelayHttpError)
    expect(elsewhere).toMatchObject({ statusCode: 503, retryAfterMs: 30_000 })
  })
})

// Parity with the legacy director's edgeAuthOrigin (cloud/apps/relay/src/edge-relay-route.ts).
describe('desktop: POST /v1/assign authOrigin', () => {
  const AUTH_ON = { DIRECTOR_FRONT_DOOR_AUTH: 'on' }
  const rawAssign = async (d: Director, country: string, capabilities?: string) => {
    const token = await signer.mint({ user: USER, host: HOST })
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, ...(capabilities ? { 'x-orca-host-capabilities': capabilities } : {}) }
    const response = await d.fetchFrom(country)(`${DIRECTOR_URL}/v1/assign`, { method: 'POST', headers, body: JSON.stringify({ v: 1, relayHostId: HOST }) })
    expect(response.status).toBe(200)
    return response.json()
  }

  it('a front-door-auth-v1 desktop handed the front door gets it as authOrigin, through the shipped client', async () => {
    const d = director(AUTH_ON)
    expect(await assign(d, { fetch: d.fetchFrom('CN') })).toEqual({ v: 1, cellUrl: FRONT_DOOR_URL, assignmentEpoch: 1, lease: expect.any(String), authOrigin: FRONT_DOOR_URL })
    expect(Object.keys(await rawAssign(d, 'CN', 'origin-alternates-v1, front-door-auth-v1')).sort()).toEqual(['assignmentEpoch', 'authOrigin', 'cellUrl', 'lease', 'v'])
  })

  it('no authOrigin key without the capability, off the front door, or with the flag off, unset or invalid', async () => {
    const d = director(AUTH_ON)
    expect(await rawAssign(d, 'CN')).not.toHaveProperty('authOrigin')
    expect(await rawAssign(d, 'CN', 'origin-alternates-v1')).not.toHaveProperty('authOrigin')
    expect(await rawAssign(d, 'US', 'front-door-auth-v1')).not.toHaveProperty('authOrigin')
    // Invalid: reported, treated as off, and assign still answers.
    for (const vars of [{}, { DIRECTOR_FRONT_DOOR_AUTH: 'off' }, { DIRECTOR_FRONT_DOOR_AUTH: 'yes' }]) {
      const off = director(vars)
      const raw = await rawAssign(off, 'CN', 'front-door-auth-v1')
      expect(raw).toMatchObject({ cellUrl: FRONT_DOOR_URL })
      expect(raw).not.toHaveProperty('authOrigin')
    }
  })
})

describe('desktop: GET /v1/regions through the shipped catalog fetch', () => {
  it('accepts the catalog, including its probe-origin ownership check', async () => {
    const catalog = await fetchRelayRegionCatalog(DIRECTOR_URL, director().fetch, 1_000)
    expect(catalog.regions.map((r) => r.region)).toEqual(['us-central1', 'asia-east2'])
  })

  it('accepts the catalog dialled on a director alias: its probe origins are under the alias', async () => {
    const d = director({ DIRECTOR_HOSTNAME_ALIASES: ALIAS_HOST })
    const catalog = await fetchRelayRegionCatalog(`https://${ALIAS_HOST}`, d.fetch, 1_000)
    expect(catalog.regions.flatMap((r) => r.probeOrigins)).toEqual([`https://us.probe.${ALIAS_HOST}`, `https://asia.probe.${ALIAS_HOST}`])
    // The primary's catalog is unchanged, and still accepted on the primary.
    expect((await fetchRelayRegionCatalog(DIRECTOR_URL, d.fetch, 1_000)).regions.flatMap((r) => r.probeOrigins)).toEqual([`https://us.probe.${new URL(DIRECTOR_URL).hostname}`, `https://asia.probe.${new URL(DIRECTOR_URL).hostname}`])
  })

  it('assigns through a director alias with the same answer the primary gives', async () => {
    const d = director({ DIRECTOR_HOSTNAME_ALIASES: ALIAS_HOST })
    expect(await assign(d, { directorUrl: `https://${ALIAS_HOST}` })).toEqual({ v: 1, cellUrl: EDGE_URL, assignmentEpoch: 1, lease: expect.any(String) })
    expect(await assign(d)).toEqual({ v: 1, cellUrl: EDGE_URL, assignmentEpoch: 1, lease: expect.any(String) })
  })
})

describe('phone: POST /v1/resolve through the shipped client', () => {
  const endpoint = { v: 1, directorUrl: DIRECTOR_URL, cellUrl: 'https://old.cell.example', assignmentEpoch: 0, relayHostId: HOST, e2eeFraming: 2 } as const

  it('resolves a paired phone to the URL its host was handed, contract keys only', async () => {
    const d = director()
    await assign(d, { fetch: d.fetchFrom('CN') })
    await pairPhone(d)
    expect(await resolveRelayEndpoint({ relay: endpoint, resumeToken: RESUME_TOKEN, fetchImpl: d.fetch })).toEqual({ ...endpoint, cellUrl: FRONT_DOOR_URL, assignmentEpoch: 1 })
    const raw = await (await d.fetch(`${DIRECTOR_URL}/v1/resolve`, { method: 'POST', body: JSON.stringify({ v: 1, relayHostId: HOST, resumeToken: RESUME_TOKEN }) })).json()
    expect(Object.keys(raw).sort()).toEqual(['assignmentEpoch', 'cellUrl', 'leaseExpiresAt', 'v'])
    expect(ResolveResponseSchema.parse(raw)).toEqual(raw)
  })

  it('a host not held here is a paced retry, never a credential refusal, as from the legacy director', async () => {
    const d = director()
    const ask = { relay: endpoint, resumeToken: RESUME_TOKEN, fetchImpl: d.fetch }
    // Phones and desktops latch a refused credential only on a director 401.
    await expect(resolveRelayEndpoint(ask)).rejects.toMatchObject({ status: 503, retryAfterMs: 15_000 })
    const raw = await d.fetch(`${DIRECTOR_URL}/v1/resolve`, { method: 'POST', body: JSON.stringify({ v: 1, relayHostId: HOST, resumeToken: RESUME_TOKEN }) })
    expect(await raw.json()).toEqual({ error: 'host_unassigned' })
    await assign(d)
    await pairPhone(d)
    await d.store().applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'us-c1', assignmentEpoch: 9 })
    await expect(resolveRelayEndpoint(ask)).rejects.toMatchObject({ status: 503 })
  })

  it('a host erased while held here is a 401; one erased after moving away or mid-move stays a retry', async () => {
    const d = director()
    const ask = { relay: endpoint, resumeToken: RESUME_TOKEN, fetchImpl: d.fetch }
    await assign(d)
    await pairPhone(d)
    const relay = d.hosts.namespace.get(HOST)
    const state = d.hosts.objects.get(HOST)!.state
    expect(await relay.adminErase(USER)).toEqual({ outcome: 'erased' })
    // Nothing but the marker: no tables, no alarm.
    expect([...state.kv.keys()]).toEqual(['erased'])
    expect(state.tables()).toBe(0)
    expect(await state.ctx.storage.getAlarm()).toBeNull()
    await expect(resolveRelayEndpoint(ask)).rejects.toMatchObject({ status: 401 })
    // The erasure job's re-run, and the sweep's wipe once something re-arms the alarm, keep it.
    expect(await relay.adminErase(USER)).toEqual({ outcome: 'erased' })
    await expect(resolveRelayEndpoint(ask)).rejects.toMatchObject({ status: 401 })
    expect(await relay['sweep'](Date.now())).toBe('wiped')
    expect([...state.kv.keys()]).toEqual(['erased'])
    await expect(resolveRelayEndpoint(ask)).rejects.toMatchObject({ status: 401 })
    // Placed again: the marker is inert, the old token is unknown to the new placement.
    await assign(d)
    await expect(resolveRelayEndpoint(ask)).rejects.toMatchObject({ status: 401 })
    await pairPhone(d)
    expect(await resolveRelayEndpoint(ask)).toMatchObject({ assignmentEpoch: expect.any(Number) })

    const moved = director()
    await assign(moved)
    await pairPhone(moved)
    await moved.store().applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'us-c1', assignmentEpoch: 9 })
    expect(await moved.hosts.namespace.get(HOST).adminErase(USER)).toEqual({ outcome: 'erased' })
    await expect(resolveRelayEndpoint({ ...ask, fetchImpl: moved.fetch })).rejects.toMatchObject({ status: 503, retryAfterMs: 15_000 })

    // Erased mid-move (frozen for export): its devices may already be on the next cell.
    const frozen = director()
    await assign(frozen)
    await pairPhone(frozen)
    frozen.store().freezeForExport()
    expect(await frozen.hosts.namespace.get(HOST).adminErase(USER)).toEqual({ outcome: 'erased' })
    await expect(resolveRelayEndpoint({ ...ask, fetchImpl: frozen.fetch })).rejects.toMatchObject({ status: 503, retryAfterMs: 15_000 })
  })

  it('an unknown token for a host held here is a 401', async () => {
    const d = director()
    await assign(d)
    await expect(resolveRelayEndpoint({ relay: endpoint, resumeToken: 'B'.repeat(43), fetchImpl: d.fetch })).rejects.toMatchObject({ status: 401 })
  })
})

describe('phone: invite move over WS /v1/connect/<host> through the shipped client', () => {
  const pairing = (inviteToken: string, assignmentEpoch = 0) => ({
    v: 1,
    directorUrl: DIRECTOR_URL,
    cellUrl: 'https://old.cell.example',
    assignmentEpoch,
    relayHostId: HOST,
    inviteToken,
    inviteExpiresAt: Date.now() + 60_000
  }) as const

  it('a valid invite is answered relay-moved with the host cell and a newer epoch', async () => {
    const d = director()
    await assign(d)
    const invite = await d.credentials().createInvite({ userId: USER, relayHostId: HOST }, 'phone-1')
    const moved = await resolvePairingInviteThroughDirector({ relay: pairing(invite.inviteToken), createSocket: phoneSocketFactory(d.fetch) })
    expect(moved).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
  })

  it('an invalid invite is refused, as the legacy director refuses it', async () => {
    const d = director()
    await assign(d)
    await expect(resolvePairingInviteThroughDirector({ relay: pairing('I'.repeat(43)), createSocket: phoneSocketFactory(d.fetch) })).rejects.toThrow('invalid relay director move')
  })
})

// Parity with the legacy director's frontDoor.hosts and alternates (cloud/apps/relay/src/
// edge-relay-control.ts edgeFrontDoorFor, edge-relay-route.ts edgeAlternateCellUrls).
describe('desktop and phone: a host listed in DIRECTOR_FRONT_DOOR_HOSTS', () => {
  const LISTED = { DIRECTOR_FRONT_DOOR_HOSTS: HOST }
  const endpoint: Parameters<typeof resolveRelayEndpoint>[0]['relay'] = { v: 1, directorUrl: DIRECTOR_URL, cellUrl: 'https://old.cell.example', assignmentEpoch: 0, relayHostId: HOST, e2eeFraming: 2 }

  it('is answered the front door from outside the front door countries, its object not forced into apac', async () => {
    const d = director(LISTED)
    expect(await assign(d, { fetch: d.fetchFrom('US'), preferredRegion: 'us-central1' })).toEqual({ v: 1, cellUrl: FRONT_DOOR_URL, assignmentEpoch: 1, lease: expect.any(String) })
    expect(d.hosts.hints.get(HOST)).toBe('enam')
    // Another host is not listed: the edge.
    const other = director({ DIRECTOR_FRONT_DOOR_HOSTS: 'ZZZZZZZZZZZZZZZZ' })
    expect(await assign(other, { fetch: other.fetchFrom('US') })).toMatchObject({ cellUrl: EDGE_URL })
  })

  it('a listed host that also asks from a front door country is placed in apac, as by country', async () => {
    const d = director(LISTED)
    expect(await assign(d, { fetch: d.fetchFrom('CN'), preferredRegion: 'us-central1' })).toMatchObject({ cellUrl: FRONT_DOOR_URL })
    expect(d.hosts.hints.get(HOST)).toBe('apac')
  })

  it('an invalid list never turns the director off: the bad entry is left out', async () => {
    const d = director({ DIRECTOR_FRONT_DOOR_HOSTS: `not-an-id, ${HOST}` })
    expect(await assign(d, { fetch: d.fetchFrom('US') })).toMatchObject({ cellUrl: FRONT_DOOR_URL })
    const bad = director({ DIRECTOR_FRONT_DOOR_HOSTS: 'not-an-id' })
    expect(await assign(bad, { fetch: bad.fetchFrom('US') })).toMatchObject({ cellUrl: EDGE_URL })
  })

  it('keeps its epoch wherever it asks from; listing and unlisting each bump it once and keep its phones', async () => {
    const unlisted = director()
    expect(await assign(unlisted, { fetch: unlisted.fetchFrom('US') })).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
    await pairPhone(unlisted)
    // The same object under a Worker with the host listed.
    const env = { ...baseEnv(signer.jwks), ...DIRECTOR_VARS, ...LISTED, HOST_RELAY: unlisted.hosts.namespace }
    const fetchListed = (country: string) => async (input: RequestInfo | URL, init?: RequestInit) => worker.fetch(Object.assign(new Request(input, init), { cf: { country } }), env)
    for (const country of ['US', 'CN', 'DE']) {
      expect(await assign(unlisted, { fetch: fetchListed(country) })).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 2 })
    }
    // Its phone kept its credential and follows to the front door.
    expect(await resolveRelayEndpoint({ relay: endpoint, resumeToken: RESUME_TOKEN, fetchImpl: fetchListed('US') })).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 2 })
    // Unlisted again: back to the edge through the changed-URL path, phones kept.
    expect(await assign(unlisted, { fetch: unlisted.fetchFrom('US') })).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 3 })
    expect(await resolveRelayEndpoint({ relay: endpoint, resumeToken: RESUME_TOKEN, fetchImpl: unlisted.fetch })).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 3 })
  })

  it('a row a legacy push left (no URL recorded): resolve answers the edge until the desktop assigns, which records the front door at its epoch, no wipe', async () => {
    const d = director(LISTED)
    await d.store().applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'edge', assignmentEpoch: 4 })
    await pairPhone(d)
    // Before any edge assign: the edge URL, what the push placed (never a same-epoch move elsewhere).
    expect(await resolveRelayEndpoint({ relay: endpoint, resumeToken: RESUME_TOKEN, fetchImpl: d.fetchFrom('US') })).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 4 })
    expect(await assign(d, { fetch: d.fetchFrom('US') })).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 4 })
    expect(await resolveRelayEndpoint({ relay: endpoint, resumeToken: RESUME_TOKEN, fetchImpl: d.fetchFrom('US') })).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 4 })
  })

  // A legacy push never clears the URL this endpoint recorded: until the next edge assign, resolve
  // and invites answer that URL at the pushed epoch (both URLs reach this object). The next edge
  // assign keeps the pushed epoch when it hands the same URL, and bumps it once when not.
  it('a legacy push landing after the edge recorded a URL keeps that URL, and the pushed epoch', async () => {
    const d = director(LISTED)
    expect(await assign(d, { fetch: d.fetchFrom('US') })).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 1 })
    await d.store().applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'edge', assignmentEpoch: 5 })
    await pairPhone(d)
    expect(await resolveRelayEndpoint({ relay: endpoint, resumeToken: RESUME_TOKEN, fetchImpl: d.fetch })).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 5 })
    expect(await assign(d, { fetch: d.fetchFrom('US') })).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 5 })
    // The same object under a Worker without the listing: the changed-URL path, phones kept.
    const env = { ...baseEnv(signer.jwks), ...DIRECTOR_VARS, HOST_RELAY: d.hosts.namespace }
    const unlisted = async (input: RequestInfo | URL, init?: RequestInit) => worker.fetch(Object.assign(new Request(input, init), { cf: { country: 'US' } }), env)
    expect(await assign(d, { fetch: unlisted })).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 6 })
    expect(await resolveRelayEndpoint({ relay: endpoint, resumeToken: RESUME_TOKEN, fetchImpl: unlisted })).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 6 })
  })

  // A pending invite naming the edge origin at the pushed epoch, for a host listed after the push
  // (the cutover): the move echoes the phone's own assignment, which it keeps and redials. A
  // same-epoch move naming the front door would be refused as not newer.
  it('a pending invite naming the edge origin for a listed legacy-pushed host is echoed, never a same-epoch move', async () => {
    const d = director(LISTED)
    await d.store().applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'edge', assignmentEpoch: 2 })
    const relay: Omit<Parameters<typeof resolvePairingInviteThroughDirector>[0]['relay'], 'inviteToken'> = { v: 1, directorUrl: DIRECTOR_URL, cellUrl: EDGE_URL, assignmentEpoch: 2, relayHostId: HOST, inviteExpiresAt: Date.now() + 60_000 }
    const invite = await d.credentials().createInvite({ userId: USER, relayHostId: HOST }, 'phone-1')
    const answer = await resolvePairingInviteThroughDirector({ relay: { ...relay, inviteToken: invite.inviteToken }, createSocket: phoneSocketFactory(d.fetchFrom('US')) }).catch((e: unknown) => e)
    expect(answer).toBeInstanceOf(RelayDirectorMoveNotNewerError)
    expect(answer).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 2, currentCellUrl: EDGE_URL, currentAssignmentEpoch: 2 })
  })

  it('an invite for a listed host moves the phone to the front door once the desktop assigned', async () => {
    const d = director(LISTED)
    await d.store().applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'edge', assignmentEpoch: 2 })
    const relay: Omit<Parameters<typeof resolvePairingInviteThroughDirector>[0]['relay'], 'inviteToken'> = { v: 1, directorUrl: DIRECTOR_URL, cellUrl: 'https://old.cell.example', assignmentEpoch: 0, relayHostId: HOST, inviteExpiresAt: Date.now() + 60_000 }
    const before = await d.credentials().createInvite({ userId: USER, relayHostId: HOST }, 'phone-1')
    expect(await resolvePairingInviteThroughDirector({ relay: { ...relay, inviteToken: before.inviteToken }, createSocket: phoneSocketFactory(d.fetchFrom('US')) })).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 2 })
    await assign(d, { fetch: d.fetchFrom('US') })
    const after = await d.credentials().createInvite({ userId: USER, relayHostId: HOST }, 'phone-2')
    expect(await resolvePairingInviteThroughDirector({ relay: { ...relay, inviteToken: after.inviteToken }, createSocket: phoneSocketFactory(d.fetchFrom('US')) })).toMatchObject({ cellUrl: FRONT_DOOR_URL, assignmentEpoch: 2 })
  })

  it('gets authOrigin with DIRECTOR_FRONT_DOOR_AUTH on, through the shipped client', async () => {
    const d = director({ ...LISTED, DIRECTOR_FRONT_DOOR_AUTH: 'on' })
    expect(await assign(d, { fetch: d.fetchFrom('US') })).toEqual({ v: 1, cellUrl: FRONT_DOOR_URL, assignmentEpoch: 1, lease: expect.any(String), authOrigin: FRONT_DOOR_URL })
  })
})

describe('desktop: POST /v1/assign alternateCellUrls (DIRECTOR_ALTERNATES)', () => {
  const rawAssign = async (d: Director, country: string, capabilities?: string) => {
    const token = await signer.mint({ user: USER, host: HOST })
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, ...(capabilities ? { 'x-orca-host-capabilities': capabilities } : {}) }
    const response = await d.fetchFrom(country)(`${DIRECTOR_URL}/v1/assign`, { method: 'POST', headers, body: JSON.stringify({ v: 1, relayHostId: HOST }) })
    expect(response.status).toBe(200)
    const body: Record<string, unknown> = await response.json()
    return body
  }

  it('listed: a listed host gets the edge as its alternate, through the shipped client', async () => {
    const d = director({ DIRECTOR_FRONT_DOOR_HOSTS: HOST, DIRECTOR_ALTERNATES: 'listed', DIRECTOR_FRONT_DOOR_AUTH: 'on' })
    expect(await assign(d, { fetch: d.fetchFrom('US') })).toEqual({ v: 1, cellUrl: FRONT_DOOR_URL, assignmentEpoch: 1, lease: expect.any(String), alternateCellUrls: [EDGE_URL], authOrigin: FRONT_DOOR_URL })
    // An unlisted host from a front door country: none under 'listed'.
    const unlisted = director({ DIRECTOR_ALTERNATES: 'listed' })
    expect(await rawAssign(unlisted, 'CN', 'origin-alternates-v1')).not.toHaveProperty('alternateCellUrls')
  })

  it('country: a host mapped by country gets them; one on the edge does not', async () => {
    const d = director({ DIRECTOR_ALTERNATES: 'country' })
    expect(await rawAssign(d, 'CN', 'origin-alternates-v1')).toMatchObject({ cellUrl: FRONT_DOOR_URL, alternateCellUrls: [EDGE_URL] })
    expect(await rawAssign(director({ DIRECTOR_ALTERNATES: 'country' }), 'US', 'origin-alternates-v1')).not.toHaveProperty('alternateCellUrls')
  })

  it('no key without the capability, with the flag off, unset or invalid; the answer is otherwise unchanged', async () => {
    const on = director({ DIRECTOR_FRONT_DOOR_HOSTS: HOST, DIRECTOR_ALTERNATES: 'country' })
    expect(Object.keys(await rawAssign(on, 'US')).sort()).toEqual(['assignmentEpoch', 'cellUrl', 'lease', 'v'])
    expect(await rawAssign(on, 'US', 'front-door-auth-v1')).not.toHaveProperty('alternateCellUrls')
    for (const vars of [{}, { DIRECTOR_ALTERNATES: 'off' }, { DIRECTOR_ALTERNATES: 'yes' }]) {
      const raw = await rawAssign(director({ DIRECTOR_FRONT_DOOR_HOSTS: HOST, ...vars }), 'US', 'origin-alternates-v1')
      expect(raw).toMatchObject({ cellUrl: FRONT_DOOR_URL })
      expect(raw).not.toHaveProperty('alternateCellUrls')
    }
  })
})
