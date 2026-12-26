// Contract replay: the shipped desktop and phone clients (their own request builders and strict
// response parsers, imported from the app sources) against the Worker's edge-native director
// answers, end to end through the router and a real host object.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { RelayCredentialStore, hashCredential } from '../../relay/src/credentials/credential-store'
import {
  AssignmentResponseSchema,
  ResolveResponseSchema
} from '../../../packages/relay-contract/src/director-messages'
import { requestRelayAssignment } from '../../../../src/main/runtime/mobile-cloud-relay/director/relay-http-client'
import { RelayAssignRateGate } from '../../../../src/main/runtime/mobile-cloud-relay/director/relay-assign-rate-gate'
import { resolveRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import { resolvePairingInviteThroughDirector } from '../../../../mobile/src/pairing/mobile-relay-invite-director'
import {
  DIRECTOR_URL,
  DIRECTOR_VARS,
  EDGE_URL,
  FRONT_DOOR_URL,
  baseEnv,
  hostNamespace,
  phoneSocketFactory,
  relaySigner,
  stubObjectGlobals,
  stubUpgradeGlobals,
  type RelaySigner
} from './director-fixture'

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
    return worker.fetch(
      Object.assign(new Request(input, init), country ? { cf: { country } } : {}),
      env
    )
  }
  const store = () => hosts.namespace.get(HOST)['database'].store
  const credentials = () => new RelayCredentialStore(store().database)
  return { hosts, fetch: fetchFrom(), fetchFrom, bodies, store, credentials }
}
type Director = ReturnType<typeof director>

// A gate per ask: a shared one makes the next ask wait out the desktop's five seconds.
const assign = async (
  d: Director,
  extra: Partial<Parameters<typeof requestRelayAssignment>[0]> = {}
) =>
  requestRelayAssignment({
    directorUrl: DIRECTOR_URL,
    relayToken: await signer.mint({ user: USER, host: HOST }),
    relayHostId: HOST,
    fetch: d.fetch,
    assignRateGate: new RelayAssignRateGate(),
    ...extra
  })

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
    expect(assignment).toEqual({
      v: 1,
      cellUrl: EDGE_URL,
      assignmentEpoch: 1,
      lease: expect.any(String)
    })
    expect(assignment.lease.length).toBeLessThanOrEqual(8 * 1024)
    const token = await signer.mint({ user: USER, host: HOST })
    const raw = await (
      await d.fetch(`${DIRECTOR_URL}/v1/assign`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ v: 1, relayHostId: HOST })
      })
    ).json()
    expect(Object.keys(raw).sort()).toEqual(['assignmentEpoch', 'cellUrl', 'lease', 'v'])
    expect(AssignmentResponseSchema.parse(raw)).toEqual(raw)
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
})

describe('phone: POST /v1/resolve through the shipped client', () => {
  const endpoint = {
    v: 1,
    directorUrl: DIRECTOR_URL,
    cellUrl: 'https://old.cell.example',
    assignmentEpoch: 0,
    relayHostId: HOST,
    e2eeFraming: 2
  } as const

  it('resolves a paired phone to the URL its host was handed, contract keys only', async () => {
    const d = director()
    await assign(d, { fetch: d.fetchFrom('CN') })
    await pairPhone(d)
    expect(
      await resolveRelayEndpoint({ relay: endpoint, resumeToken: RESUME_TOKEN, fetchImpl: d.fetch })
    ).toEqual({ ...endpoint, cellUrl: FRONT_DOOR_URL, assignmentEpoch: 1 })
    const raw = await (
      await d.fetch(`${DIRECTOR_URL}/v1/resolve`, {
        method: 'POST',
        body: JSON.stringify({ v: 1, relayHostId: HOST, resumeToken: RESUME_TOKEN })
      })
    ).json()
    expect(Object.keys(raw).sort()).toEqual(['assignmentEpoch', 'cellUrl', 'leaseExpiresAt', 'v'])
    expect(ResolveResponseSchema.parse(raw)).toEqual(raw)
  })

  it('a host not held here is a paced retry, never a credential refusal, as from the legacy director', async () => {
    const d = director()
    const ask = { relay: endpoint, resumeToken: RESUME_TOKEN, fetchImpl: d.fetch }
    // Phones and desktops latch a refused credential only on a director 401.
    await expect(resolveRelayEndpoint(ask)).rejects.toMatchObject({
      status: 503,
      retryAfterMs: 15_000
    })
    const raw = await d.fetch(`${DIRECTOR_URL}/v1/resolve`, {
      method: 'POST',
      body: JSON.stringify({ v: 1, relayHostId: HOST, resumeToken: RESUME_TOKEN })
    })
    expect(await raw.json()).toEqual({ error: 'host_unassigned' })
    await assign(d)
    await pairPhone(d)
    await d
      .store()
      .applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'us-c1', assignmentEpoch: 9 })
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
    expect(await relay['erasure'].sweep(Date.now())).toBe('wiped')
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
    await moved
      .store()
      .applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'us-c1', assignmentEpoch: 9 })
    expect(await moved.hosts.namespace.get(HOST).adminErase(USER)).toEqual({ outcome: 'erased' })
    await expect(resolveRelayEndpoint({ ...ask, fetchImpl: moved.fetch })).rejects.toMatchObject({
      status: 503,
      retryAfterMs: 15_000
    })

    // Erased mid-move (frozen for export): its devices may already be on the next cell.
    const frozen = director()
    await assign(frozen)
    await pairPhone(frozen)
    frozen.store().freezeForExport()
    expect(await frozen.hosts.namespace.get(HOST).adminErase(USER)).toEqual({ outcome: 'erased' })
    await expect(resolveRelayEndpoint({ ...ask, fetchImpl: frozen.fetch })).rejects.toMatchObject({
      status: 503,
      retryAfterMs: 15_000
    })
  })
})

describe('phone: invite move over WS /v1/connect/<host> through the shipped client', () => {
  const pairing = (inviteToken: string, assignmentEpoch = 0) =>
    ({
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
    const invite = await d
      .credentials()
      .createInvite({ userId: USER, relayHostId: HOST }, 'phone-1')
    const moved = await resolvePairingInviteThroughDirector({
      relay: pairing(invite.inviteToken),
      createSocket: phoneSocketFactory(d.fetch)
    })
    expect(moved).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
  })

  it('an invalid invite is refused, as the legacy director refuses it', async () => {
    const d = director()
    await assign(d)
    await expect(
      resolvePairingInviteThroughDirector({
        relay: pairing('I'.repeat(43)),
        createSocket: phoneSocketFactory(d.fetch)
      })
    ).rejects.toThrow('invalid relay director move')
  })
})
