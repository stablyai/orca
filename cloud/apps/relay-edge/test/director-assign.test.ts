// The host object as its own director: the epoch rules (director-removal.md §3) and the object's
// answers for assign, resume and invite, on a real object store (node:sqlite).
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { RelayCredentialStore, hashCredential } from '../../relay/src/credentials/credential-store'
import { TAKE_BACK_AFTER_MS, planDirectorAssign } from '../src/director-assign'
import { DIRECTOR_URL_KEY } from '../src/host-relay-director'
import { DIRECTOR_VARS, EDGE_URL, FRONT_DOOR_URL, baseEnv, hostNamespace, stubObjectGlobals } from './director-fixture'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown
    ) {}
  }
}))
const { HostRelay } = await import('../src/host-relay')

const HOST = 'AbCdEfGhIjKlMnOp'
const USER = 'user-1'
const CELL = 'edge'
const ask = (cellUrl = EDGE_URL, userId = USER) => ({ userId, relayHostId: HOST, cellUrl })
const stored = (epoch: number, over: Partial<{ userId: string; cellId: string }> = {}) => ({ userId: USER, relayHostId: HOST, cellId: CELL, assignmentEpoch: epoch, ...over })

describe('director assign epoch rules', () => {
  const plan = (input: Partial<Parameters<typeof planDirectorAssign>[0]>) =>
    planDirectorAssign({ current: null, handedUrl: undefined, servedUrls: [EDGE_URL, FRONT_DOOR_URL], connected: false, frozen: false, cellId: CELL, ask: ask(), takeBack: false, updatedAt: null, now: 0, ...input })

  it('keeps the epoch of a legacy push (no URL recorded): both URLs reach this object', () => {
    expect(plan({ current: stored(4), ask: ask(FRONT_DOOR_URL) })).toMatchObject({ outcome: 'assign', assignmentEpoch: 4, write: null })
  })

  it('another account on the same machine gets a newer epoch and none of the earlier data', () => {
    expect(plan({ current: stored(4), handedUrl: EDGE_URL, ask: ask(EDGE_URL, 'user-2') })).toMatchObject({ outcome: 'assign', assignmentEpoch: 5, write: { wipe: true } })
  })

  it('keeps the URL and epoch of a connected host whose ask may not switch it, whatever its country', () => {
    const sticky = { current: stored(4), handedUrl: EDGE_URL, connected: true, ask: { ...ask(FRONT_DOOR_URL), switchable: false } }
    expect(plan(sticky)).toEqual({ outcome: 'assign', cellUrl: EDGE_URL, assignmentEpoch: 4, write: null })
    const switched = { outcome: 'assign', cellUrl: FRONT_DOOR_URL, assignmentEpoch: 5, write: { wipe: false } }
    // A real reconnect, a host with no live control, a URL no longer served, an older Worker's ask.
    expect(plan({ ...sticky, ask: { ...ask(FRONT_DOOR_URL), switchable: true } })).toEqual(switched)
    expect(plan({ ...sticky, connected: false })).toEqual(switched)
    expect(plan({ ...sticky, servedUrls: [FRONT_DOOR_URL] })).toEqual(switched)
    expect(plan({ ...sticky, ask: ask(FRONT_DOOR_URL) })).toEqual(switched)
    // Another account is never answered the earlier one's placement.
    expect(plan({ ...sticky, ask: { ...ask(FRONT_DOOR_URL, 'user-2'), switchable: false } })).toEqual({ ...switched, write: { wipe: true } })
    expect(plan({ ...sticky, frozen: true })).toEqual({ outcome: 'frozen' })
  })

  it('never takes a host frozen for a move', () => {
    expect(plan({ current: stored(4), frozen: true })).toEqual({ outcome: 'frozen' })
    expect(plan({ current: stored(4, { cellId: 'us-c1' }), frozen: true, takeBack: true, updatedAt: 0, now: TAKE_BACK_AFTER_MS })).toEqual({ outcome: 'frozen' })
  })

  it('takes back a host left on another cell only when enabled and the row has settled, with none of its devices', () => {
    const away = stored(4, { cellId: 'us-c1' })
    expect(plan({ current: away, updatedAt: 0, now: TAKE_BACK_AFTER_MS })).toEqual({ outcome: 'elsewhere' })
    expect(plan({ current: away, takeBack: true, updatedAt: 0, now: TAKE_BACK_AFTER_MS - 1 })).toEqual({ outcome: 'elsewhere' })
    expect(plan({ current: away, takeBack: true, updatedAt: null, now: TAKE_BACK_AFTER_MS })).toEqual({ outcome: 'elsewhere' })
    expect(plan({ current: away, takeBack: true, updatedAt: 0, now: TAKE_BACK_AFTER_MS })).toMatchObject({ outcome: 'assign', assignmentEpoch: 5, write: { wipe: true } })
    // Another account's leftover row: taken back the same way.
    expect(plan({ current: stored(4, { cellId: 'us-c1', userId: 'user-2' }), takeBack: true, updatedAt: 0, now: TAKE_BACK_AFTER_MS })).toMatchObject({ outcome: 'assign', assignmentEpoch: 5, write: { wipe: true } })
  })
})

describe('HostRelay as the director', () => {
  beforeAll(stubObjectGlobals)
  const setup = (backendOrVars: string | Record<string, string> = 'object') => {
    const backend = typeof backendOrVars === 'string' ? backendOrVars : 'object'
    const vars = typeof backendOrVars === 'string' ? {} : { ...DIRECTOR_VARS, ...backendOrVars }
    const env: Record<string, unknown> = { ...baseEnv('{"keys":[]}'), EDGE_BACKEND: backend, SPIKE_DEBUG: '1', ...vars }
    const hosts = hostNamespace((ctx) => new HostRelay(ctx, env))
    env.HOST_RELAY = hosts.namespace
    const relay = hosts.namespace.get(HOST)
    const state = hosts.objects.get(HOST)!.state
    const store = () => new RelayCredentialStore(relay['store'].database)
    return { relay, state, store }
  }

  it('answers an epoch the host hello then accepts, and keeps it across asks', async () => {
    const { relay, state } = setup()
    expect(await relay.directorAssign(ask())).toEqual({ outcome: 'assigned', cellUrl: EDGE_URL, assignmentEpoch: 1 })
    expect(await relay.directorAssign(ask())).toEqual({ outcome: 'assigned', cellUrl: EDGE_URL, assignmentEpoch: 1 })
    expect(state.kv.get(DIRECTOR_URL_KEY)).toBe(EDGE_URL)
    expect(await relay['store'].verifyAssignment(USER, HOST, 1)).toBe(true)
    // A URL change: the old epoch no longer passes hello (WRONG_CELL, the desktop re-asks).
    expect(await relay.directorAssign(ask(FRONT_DOOR_URL))).toEqual({ outcome: 'assigned', cellUrl: FRONT_DOOR_URL, assignmentEpoch: 2 })
    expect(await relay['store'].verifyAssignment(USER, HOST, 1)).toBe(false)
    expect(await relay['store'].verifyAssignment(USER, HOST, 2)).toBe(true)
  })

  it('refuses a host the legacy director placed on another cell, and answers nothing on other backends', async () => {
    const { relay } = setup()
    await relay['store'].applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'us-c1', assignmentEpoch: 3 })
    expect(await relay.directorAssign(ask())).toEqual({ outcome: 'elsewhere' })
    expect(await setup('spike').relay.directorAssign(ask())).toEqual({ outcome: 'unavailable' })
  })

  it('with take-back on, takes a settled leftover row back: newer epoch, hello passes, old devices and invites gone', async () => {
    const { relay, store } = setup({ DIRECTOR_TAKE_BACK: '1' })
    const device = {
      user_id: USER,
      relay_host_id: HOST,
      relay_device_id: 'phone-1',
      current_hash: hashCredential('C'.repeat(43)),
      current_version: 1,
      current_expires_at: Date.now() + 86_400_000,
      grace_hash: null,
      grace_version: null,
      grace_expires_at: null,
      revoked_at: null,
      updated_at: Date.now()
    }
    // On the edge with a device set (as a legacy move onto the edge brings one) and an open invite.
    await relay['store'].applyAssignment({ userId: USER, relayHostId: HOST, cellId: CELL, assignmentEpoch: 2, devices: [device] })
    await store().createInvite({ userId: USER, relayHostId: HOST }, 'phone-2')
    expect(relay['store'].exportDevices()).toHaveLength(1)
    const invites = () => relay['store']['sql'].exec('SELECT COUNT(*) AS n FROM relay_invites').toArray()[0].n
    expect(invites()).toBe(1)
    // Moved away (the director exported the devices first), then the other cell went away.
    await relay['store'].applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'us-c1', assignmentEpoch: 3 }, Date.now() - TAKE_BACK_AFTER_MS)
    expect(await relay.directorAssign(ask())).toEqual({ outcome: 'assigned', cellUrl: EDGE_URL, assignmentEpoch: 4 })
    expect(await relay['store'].verifyAssignment(USER, HOST, 4)).toBe(true)
    expect(relay['store'].exportDevices()).toEqual([])
    expect(invites()).toBe(0)
  })

  it('with take-back on, legacy writes are refused and cannot undo a take-back', async () => {
    const { relay } = setup({ DIRECTOR_TAKE_BACK: '1' })
    await relay['store'].applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'us-c1', assignmentEpoch: 3 }, Date.now() - TAKE_BACK_AFTER_MS)
    expect(await relay.directorAssign(ask())).toEqual({ outcome: 'assigned', cellUrl: EDGE_URL, assignmentEpoch: 4 })
    // A legacy evacuation or fence worker still running: its export and its push away are refused.
    expect(await relay.adminExport(null)).toEqual({ outcome: 'director_owned' })
    expect(await relay.adminDrain(null)).toEqual({ outcome: 'director_owned' })
    expect(await relay.adminAssign({ userId: USER, relayHostId: HOST, cellId: 'us-c2', assignmentEpoch: 9 }, null)).toEqual({ outcome: 'director_owned' })
    expect(relay['store'].frozen()).toBe(false)
    expect(await relay['store'].verifyAssignment(USER, HOST, 4)).toBe(true)
    // Off: the legacy director's writes apply as today.
    const off = setup()
    expect(await off.relay.adminAssign({ userId: USER, relayHostId: HOST, cellId: 'us-c2', assignmentEpoch: 9 }, null)).toMatchObject({ outcome: 'applied' })
  })

  it('with take-back on, a row that changed recently stays the legacy director\'s', async () => {
    const { relay } = setup({ DIRECTOR_TAKE_BACK: '1' })
    await relay['store'].applyAssignment({ userId: USER, relayHostId: HOST, cellId: 'us-c1', assignmentEpoch: 3 })
    expect(await relay.directorAssign(ask())).toEqual({ outcome: 'elsewhere' })
  })

  it('verifies resume tokens and invites with the URL it handed out', async () => {
    const { relay, store } = setup()
    await relay.directorAssign(ask(FRONT_DOOR_URL))
    const invite = await store().createInvite({ userId: USER, relayHostId: HOST }, 'phone-1')
    const inviteBody = { relayHostId: HOST, kind: 'invite' as const, tokenHash: hashCredential(invite.inviteToken) }
    expect(await relay.directorVerify(inviteBody, EDGE_URL)).toEqual({ outcome: 'verified', cellUrl: FRONT_DOOR_URL, assignmentEpoch: 1 })
    // An invite is never a resume token.
    expect(await relay.directorVerify({ ...inviteBody, kind: 'resume' }, EDGE_URL)).toEqual({ outcome: 'none' })
    expect(await relay.directorVerify({ ...inviteBody, tokenHash: hashCredential('B'.repeat(43)) }, EDGE_URL)).toEqual({ outcome: 'none' })
  })

  it('a legacy-pushed host is answered with the fallback URL', async () => {
    const { relay, store } = setup()
    await relay['store'].applyAssignment({ userId: USER, relayHostId: HOST, cellId: CELL, assignmentEpoch: 6 })
    const invite = await store().createInvite({ userId: USER, relayHostId: HOST }, 'phone-1')
    expect(await relay.directorVerify({ relayHostId: HOST, kind: 'invite', tokenHash: hashCredential(invite.inviteToken) }, EDGE_URL)).toEqual({
      outcome: 'verified',
      cellUrl: EDGE_URL,
      assignmentEpoch: 6
    })
  })

  it('an object that never held a host answers not_here and creates no storage', async () => {
    const { relay, state } = setup()
    expect(await relay.directorVerify({ relayHostId: HOST, kind: 'resume', tokenHash: hashCredential('A'.repeat(43)) }, EDGE_URL)).toEqual({ outcome: 'not_here' })
    expect(state.tables()).toBe(0)
    expect(state.kv.size).toBe(0)
  })
})
