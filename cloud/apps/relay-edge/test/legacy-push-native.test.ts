// A load-balancer rollback of /v1/assign to the legacy director, after the edge director assigned
// hosts natively: the legacy director's database is behind the objects, so its pushes carry stale
// device sets (empty for a host the edge placed first, empty for a reclaim). The object stays the
// source of truth for the devices of the account it holds; the epoch still moves forward.
// The pushes below are the legacy director's real shapes (AssignBodySchema, as /__admin/assign parses them).
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { RelayCredentialStore } from '../../relay/src/credentials/credential-store'
import { AssignBodySchema, type DeviceRow } from '../src/admin'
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
const OTHER = 'user-2'
const CELL = 'edge'

function device(id: string, userId = USER, revokedAt: number | null = null): DeviceRow {
  return {
    user_id: userId,
    relay_host_id: HOST,
    relay_device_id: id,
    current_hash: 'h'.repeat(43),
    current_version: 1,
    current_expires_at: Date.now() + 86_400_000,
    grace_hash: null,
    grace_version: null,
    grace_expires_at: null,
    revoked_at: revokedAt,
    updated_at: Date.now()
  }
}

// What the legacy director pushes: its row's placement on the edge, with its database's device set
// (pushOnto), or none (an epoch bump of a host already there).
const push = (assignmentEpoch: number, devices: DeviceRow[] | undefined, userId = USER, cellId = CELL) =>
  AssignBodySchema.parse({ userId, relayHostId: HOST, cellId, assignmentEpoch, ...(devices === undefined ? {} : { devices }), locationHint: 'enam' })

function setup() {
  beforeAll(stubObjectGlobals)
  return () => {
    const env: Record<string, unknown> = { ...baseEnv('{"keys":[]}'), ...DIRECTOR_VARS }
    const metrics: string[] = []
    env.METRICS = { writeDataPoint: ({ blobs }: { blobs: string[] }) => metrics.push(`${blobs[0]}:${blobs[1]}`) }
    const hosts = hostNamespace((ctx) => new HostRelay(ctx, env))
    env.HOST_RELAY = hosts.namespace
    const relay = hosts.namespace.get(HOST)
    const state = hosts.objects.get(HOST)!.state
    const devices = () => relay['store'].exportDevices().map((d) => [d.user_id, d.relay_device_id, d.revoked_at])
    // A phone paired (or revoked) on the object: never in the legacy director's database.
    const pair = async (id: string, userId = USER, revokedAt: number | null = null) => {
      const d = device(id, userId, revokedAt)
      await relay['store'].database.query(
        `INSERT INTO relay_devices (user_id, relay_host_id, relay_device_id, current_hash, current_version, current_expires_at,
           grace_hash, grace_version, grace_expires_at, revoked_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, NULL, NULL, NULL, ?, ?)`,
        [d.user_id, HOST, d.relay_device_id, d.current_hash, d.current_expires_at, d.revoked_at, d.updated_at]
      )
    }
    const invites = () => Number(relay['store']['sql'].exec('SELECT COUNT(*) AS n FROM relay_invites').toArray()[0].n)
    const credentials = () => new RelayCredentialStore(relay['store'].database)
    const native = (userId = USER, cellUrl = EDGE_URL) => relay.directorAssign({ userId, relayHostId: HOST, cellUrl })
    return { relay, state, devices, pair, invites, credentials, native, metrics }
  }
}

describe('a legacy push onto a natively assigned host', () => {
  const make = setup()

  it('an edge-born host: the legacy insert at epoch 1 with no devices keeps the phones', async () => {
    const h = make()
    expect(await h.native()).toEqual({ outcome: 'assigned', cellUrl: EDGE_URL, assignmentEpoch: 1 })
    await h.pair('phone-1')
    await h.credentials().createInvite({ userId: USER, relayHostId: HOST }, 'phone-2')
    expect(await h.relay.adminAssign(push(1, []), null)).toEqual({ outcome: 'unchanged', assignmentEpoch: 1 })
    expect(h.devices()).toEqual([[USER, 'phone-1', null]])
    expect(h.invites()).toBe(1)
    expect(await h.relay['store'].verifyAssignment(USER, HOST, 1)).toBe(true)
    expect(h.metrics).toContain('director:legacy_assign:devices_kept')
  })

  it('an edge-bumped host: the stale push is refused with the edge epoch, the reclaim above it moves the epoch and keeps the phones', async () => {
    const h = make()
    await h.native()
    expect(await h.native(USER, FRONT_DOOR_URL)).toMatchObject({ assignmentEpoch: 2 })
    await h.pair('phone-1')
    // The legacy row still says epoch 1: refused, and the edge names its epoch to mint above.
    expect(await h.relay.adminAssign(push(1, []), null)).toEqual({ outcome: 'stale', assignmentEpoch: 2 })
    expect(h.devices()).toEqual([[USER, 'phone-1', null]])
    // Its reclaim: a newer epoch with an empty set. The epoch moves (the desktop's next hello at 3
    // passes, so it converges); the phones stay.
    expect(await h.relay.adminAssign(push(3, []), null)).toEqual({ outcome: 'applied', assignmentEpoch: 3 })
    expect(h.devices()).toEqual([[USER, 'phone-1', null]])
    expect(await h.relay['store'].verifyAssignment(USER, HOST, 3)).toBe(true)
    expect(await h.relay['store'].verifyAssignment(USER, HOST, 2)).toBe(false)
  })

  it('a phone revoked on the object stays revoked whatever the push carries', async () => {
    const h = make()
    await h.native()
    const revokedAt = Date.now() - 1_000
    await h.pair('phone-1', USER, revokedAt)
    // The legacy database's stale copy, unrevoked, plus a phone the object never had.
    expect(await h.relay.adminAssign(push(2, [device('phone-1'), device('phone-9')]), null)).toMatchObject({ outcome: 'applied' })
    expect(h.devices()).toEqual([[USER, 'phone-1', revokedAt]])
  })

  it('a push without devices (an epoch bump) changes nothing but the epoch, as before', async () => {
    const h = make()
    await h.native()
    await h.pair('phone-1')
    expect(await h.relay.adminAssign(push(2, undefined), null)).toMatchObject({ outcome: 'applied' })
    expect(h.devices()).toEqual([[USER, 'phone-1', null]])
    expect(h.metrics).not.toContain('director:legacy_assign:devices_kept')
  })

  it('a push for another account still wipes, at a newer epoch; the native account switch too', async () => {
    const h = make()
    await h.native()
    await h.pair('phone-1')
    await h.credentials().createInvite({ userId: USER, relayHostId: HOST }, 'phone-2')
    expect(await h.relay.adminAssign(push(2, [device('phone-b', OTHER)], OTHER), null)).toEqual({ outcome: 'applied', assignmentEpoch: 2 })
    expect(h.devices()).toEqual([[OTHER, 'phone-b', null]])
    expect(h.invites()).toBe(0)
    // At the same epoch another account is a conflict, as before: nothing changes.
    expect(await h.relay.adminAssign(push(2, [], USER), null)).toEqual({ outcome: 'conflict', assignmentEpoch: 2 })
    expect(h.devices()).toEqual([[OTHER, 'phone-b', null]])

    const s = make()
    await s.native()
    await s.pair('phone-1')
    expect(await s.native(OTHER)).toMatchObject({ assignmentEpoch: 2 })
    expect(s.devices()).toEqual([])
  })

  it('an account switched on the legacy director and back: the first account comes back with the set it is pushed', async () => {
    const h = make()
    await h.native()
    await h.pair('phone-1')
    // Switched to another account (its push wipes), then back with a reclaim (empty set).
    await h.relay.adminAssign(push(2, [], OTHER), null)
    await h.pair('phone-b', OTHER)
    expect(await h.relay.adminAssign(push(3, [], USER), null)).toEqual({ outcome: 'applied', assignmentEpoch: 3 })
    expect(h.devices()).toEqual([])
    // From then on the object holds this account again: its later pushes keep its phones.
    await h.pair('phone-2')
    expect(await h.relay.adminAssign(push(4, []), null)).toMatchObject({ outcome: 'applied' })
    expect(h.devices()).toEqual([[USER, 'phone-2', null]])
  })
})

describe('a legacy push onto a host never natively assigned (every host today): unchanged', () => {
  const make = setup()

  it('installs the pushed set, and the retried first push replaces it with its snapshot', async () => {
    const h = make()
    expect(await h.relay.adminAssign(push(1, [device('phone-1')]), null)).toEqual({ outcome: 'applied', assignmentEpoch: 1 })
    expect(await h.relay.adminAssign(push(1, [device('phone-2')]), null)).toEqual({ outcome: 'unchanged', assignmentEpoch: 1 })
    expect(h.devices()).toEqual([[USER, 'phone-2', null]])
    // A newer push for the same account with its set: installed.
    expect(await h.relay.adminAssign(push(2, []), null)).toMatchObject({ outcome: 'applied' })
    expect(h.devices()).toEqual([])
    expect(h.state.kv.has(DIRECTOR_URL_KEY)).toBe(false)
    expect(h.metrics).not.toContain('director:legacy_assign:devices_kept')
  })
})

describe('erasure, export and moves off the cell', () => {
  const make = setup()

  it('an erased host is no longer natively assigned: a push after the erasure installs its set', async () => {
    const h = make()
    await h.native()
    await h.pair('phone-1')
    expect(await h.relay.adminErase(USER, null)).toEqual({ outcome: 'erased' })
    expect(h.state.kv.has(DIRECTOR_URL_KEY)).toBe(false)
    expect(await h.relay.adminAssign(push(1, [device('phone-2')]), null)).toEqual({ outcome: 'applied', assignmentEpoch: 1 })
    expect(h.devices()).toEqual([[USER, 'phone-2', null]])
  })

  it('a move off the edge takes the exported snapshot; a move back onto it installs the set it brings', async () => {
    const h = make()
    await h.native()
    const revokedAt = Date.now() - 1_000
    await h.pair('phone-1')
    await h.pair('phone-r', USER, revokedAt)
    const exported = await h.relay.adminExport(null)
    expect(exported).toMatchObject({ outcome: 'exported' })
    const snapshot = exported.outcome === 'exported' ? exported.devices : []
    expect(snapshot.map((d) => [d.relay_device_id, d.revoked_at])).toEqual([['phone-1', null], ['phone-r', revokedAt]])
    // Moved away (its departure push landed), then back with the set the other cell holds now.
    expect(await h.relay.adminAssign(push(2, undefined, USER, 'us-c1'), null)).toMatchObject({ outcome: 'applied' })
    expect(await h.relay.adminAssign(push(3, [...snapshot, device('phone-3')]), null)).toMatchObject({ outcome: 'applied' })
    expect(h.devices()).toEqual([[USER, 'phone-1', null], [USER, 'phone-3', null], [USER, 'phone-r', revokedAt]])
  })

  // Exported and moved away, but the departure push never landed: the row still names this cell.
  // The host comes back with the set the other cell holds: a phone revoked there, one paired there.
  const away = async (h: ReturnType<typeof make>) => {
    await h.native()
    await h.pair('phone-1')
    await h.pair('phone-2')
    expect(await h.relay.adminExport(null)).toMatchObject({ outcome: 'exported' })
    const revokedAway = Date.now()
    return [device('phone-1'), device('phone-2', USER, revokedAway), device('phone-3')]
  }

  it('a return after an unlanded departure installs the set it brings, while frozen', async () => {
    const h = make()
    const back = await away(h)
    expect(await h.relay.adminAssign(push(3, back), null)).toEqual({ outcome: 'applied', assignmentEpoch: 3 })
    expect(h.devices().map(([, id, revoked]) => [id, revoked !== null])).toEqual([['phone-1', false], ['phone-2', true], ['phone-3', false]])
    // That push made the object the source of truth again: a later stale push keeps its set.
    expect(await h.relay.adminAssign(push(4, []), null)).toMatchObject({ outcome: 'applied' })
    expect(h.devices()).toHaveLength(3)
  })

  it('a return after an unlanded departure installs the set it brings, after the freeze lapsed and the sweep ran', async () => {
    const h = make()
    const back = await away(h)
    vi.useFakeTimers({ now: Date.now() + 10 * 60_000 })
    try {
      expect(h.relay['store'].frozen()).toBe(false)
      expect(await h.relay['sweep'](Date.now())).toBe('swept')
      expect(await h.relay.adminAssign(push(3, back), null)).toEqual({ outcome: 'applied', assignmentEpoch: 3 })
    } finally {
      vi.useRealTimers()
    }
    expect(h.devices().map(([, id, revoked]) => [id, revoked !== null])).toEqual([['phone-1', false], ['phone-2', true], ['phone-3', false]])
  })

  it('an export abandoned, then a native assign: the object is the source of truth again', async () => {
    const h = make()
    await away(h)
    vi.useFakeTimers({ now: Date.now() + 60_000 })
    try {
      // Refused while frozen; once it lapsed the host asks here again (no row write: same URL).
      expect(await h.native()).toEqual({ outcome: 'assigned', cellUrl: EDGE_URL, assignmentEpoch: 1 })
      expect(await h.relay.adminAssign(push(2, []), null)).toEqual({ outcome: 'applied', assignmentEpoch: 2 })
    } finally {
      vi.useRealTimers()
    }
    expect(h.devices()).toEqual([[USER, 'phone-1', null], [USER, 'phone-2', null]])
  })

  it('the sticky check\'s device-less probe at epoch 1, then its reclaim: no export, the phones stay', async () => {
    const h = make()
    await h.native()
    await h.pair('phone-1')
    expect(await h.relay.adminAssign(push(1, undefined), null)).toEqual({ outcome: 'unchanged', assignmentEpoch: 1 })
    expect(await h.relay.adminAssign(push(2, []), null)).toEqual({ outcome: 'applied', assignmentEpoch: 2 })
    expect(h.devices()).toEqual([[USER, 'phone-1', null]])
    // On an edge-bumped host the probe is refused and changes nothing.
    expect(await h.native(USER, FRONT_DOOR_URL)).toMatchObject({ assignmentEpoch: 3 })
    expect(await h.relay.adminAssign(push(1, undefined), null)).toEqual({ outcome: 'stale', assignmentEpoch: 3 })
    expect(h.devices()).toEqual([[USER, 'phone-1', null]])
  })
})
