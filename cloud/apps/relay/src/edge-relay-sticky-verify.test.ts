import { afterEach, describe, expect, it, vi } from 'vitest'
import { openInMemoryRelayDatabase, type RelayDatabase } from './database.js'
import {
  EdgeAdminUnavailableError,
  type EdgeAdmin,
  type EdgeAssignBody,
  type EdgeDeviceRow
} from './edge-admin-client.js'
import {
  EDGE_CELL_ID,
  EDGE_DISPLACED_CHECK_WINDOW_MS,
  EDGE_STICKY_HOLDER_LIVE_MS,
  EDGE_EXPORT_FREEZE_MS,
  EDGE_STICKY_VERIFIED_TTL_MS,
  EDGE_STICKY_VERIFY_CONCURRENCY,
  EDGE_STICKY_VERIFY_PER_SECOND,
  EdgeAssignments,
  EdgeMoveBusyError,
  type EdgeRelayConfig
} from './edge-relay.js'

// ORCA_RELAY_EDGE_STICKY_VERIFY=1 (#48050): the sticky check asks the edge itself.
// One machine (one relayHostId) signed into two accounts. Its edge object is keyed by the host id
// alone and holds one assignment, so the second account's move takes it at a newer epoch.
const EDGE_URL = 'https://edge.relay.example.test'
const DOOR = 'https://door.relay.example.test'
const HOST = 'abcdefghijklmnop'
const FIRST = { userId: 'account-first', relayHostId: HOST }
const SECOND = { userId: 'account-second', relayHostId: HOST }
const START = 1_000_000

const databases: RelayDatabase[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const database of databases.splice(0)) { await database.close() }
})

// The edge object's rules (relay-edge object-store.ts applyAssignment): epochs only move forward;
// the same epoch must be the same placement (account and cell); a push with devices replaces the
// object's host data, one without keeps it.
class FakeHostRelay implements EdgeAdmin {
  assignment: { userId: string; cellId: string; assignmentEpoch: number } | null = null
  devices: EdgeDeviceRow[] = []
  pushes: EdgeAssignBody[] = []
  down = false
  // Pushes taken before the edge becomes unreachable (undefined: never).
  downAfter: number | undefined
  // An export's freeze (edge_move) that no push lifted: hellos are refused. Any applied or
  // unchanged push clears it, as applyAssignment's DELETE FROM edge_move does.
  frozen = false

  async assign(body: EdgeAssignBody) {
    this.pushes.push(body)
    if (this.down || (this.downAfter !== undefined && this.pushes.length > this.downAfter)) {
      throw new EdgeAdminUnavailableError('network')
    }
    const current = this.assignment
    if (current && body.assignmentEpoch < current.assignmentEpoch) {
      return { outcome: 'stale' as const, assignmentEpoch: current.assignmentEpoch }
    }
    if (current && body.assignmentEpoch === current.assignmentEpoch) {
      if (current.cellId !== body.cellId || current.userId !== body.userId) {
        return { outcome: 'conflict' as const, assignmentEpoch: current.assignmentEpoch }
      }
      if (body.devices) { this.devices = body.devices }
      this.frozen = false
      return { outcome: 'unchanged' as const, assignmentEpoch: current.assignmentEpoch }
    }
    this.frozen = false
    this.assignment = { userId: body.userId, cellId: body.cellId, assignmentEpoch: body.assignmentEpoch }
    if (body.cellId === EDGE_CELL_ID && body.devices) { this.devices = body.devices }
    return { outcome: 'applied' as const, assignmentEpoch: body.assignmentEpoch }
  }

  // What the edge refuses with 4409: a hello whose account or epoch is not the object's.
  accepts(identity: { userId: string }, assignmentEpoch: number): boolean {
    return !this.frozen && this.assignment?.userId === identity.userId && this.assignment.assignmentEpoch === assignmentEpoch
  }

  exports = 0
  // An export: refused while live, else the object freezes (cleared by the next push here).
  async exportHost() {
    this.exports += 1
    this.frozen = true
    return { outcome: 'exported' as const, assignment: null, devices: [] }
  }

  async drain() {
    return { outcome: 'idle' as const }
  }
}

// Every statement, inside transactions too, so a test can see what a sticky ask reads.
function recording(database: RelayDatabase, statements: string[]): RelayDatabase {
  const wrap = (inner: RelayDatabase): RelayDatabase => ({
    dialect: inner.dialect,
    query: (sql, params) => {
      statements.push(sql)
      return inner.query(sql, params)
    },
    queryLocked: (sql, params, options) => {
      statements.push(sql)
      return inner.queryLocked(sql, params, options)
    },
    transaction: (operation, options) => inner.transaction((transaction) => operation(wrap(transaction)), options),
    close: () => inner.close()
  })
  return wrap(database)
}

// The sticky check's push: the row's own placement again, without devices.
function probe(identity: { userId: string }, assignmentEpoch: number) {
  return [identity.userId, assignmentEpoch, undefined]
}
const shape = (pushes: EdgeAssignBody[]) => pushes.map((push) => [push.userId, push.assignmentEpoch, push.devices])

function device(identity: { userId: string; relayHostId: string }, id: string): EdgeDeviceRow {
  return {
    user_id: identity.userId,
    relay_host_id: identity.relayHostId,
    relay_device_id: id,
    current_hash: `hash-${id}`,
    current_version: 1,
    current_expires_at: 2_000_000_000_000,
    grace_hash: null,
    grace_version: null,
    grace_expires_at: null,
    revoked_at: null,
    updated_at: 1_700_000_000_000
  }
}

async function setup(frontDoorUrls?: ReadonlySet<string>, stickyVerify = true) {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const raw = await openInMemoryRelayDatabase()
  databases.push(raw)
  const statements: string[] = []
  const database = recording(raw, statements)
  const relay = new FakeHostRelay()
  let now = START
  const config: EdgeRelayConfig = {
    cellUrl: EDGE_URL,
    rolloutPercent: 0,
    allowHosts: new Set(),
    denyHosts: new Set(),
    regions: new Set(['us-central1']),
    control: () => ({ mode: 'on' }),
    ...(frontDoorUrls ? { frontDoorUrls } : {}),
    ...(stickyVerify ? { stickyVerify: true } : {})
  }
  const edge = new EdgeAssignments(database, config, () => now, relay)
  ;(console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls.length = 0
  const counterLines = () =>
    (console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.includes('orca_relay_edge_sticky_verify'))
      .map((line) => JSON.parse(line) as Record<string, number>)
  await edge.ensureEdgeCell()
  const addDevice = async (row: EdgeDeviceRow) => {
    const columns = Object.keys(row)
    await raw.query(
      `INSERT INTO relay_devices (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      Object.values(row)
    )
  }
  const rowEpoch = async (identity: { userId: string }) =>
    Number(
      (
        await raw.query(`SELECT assignment_epoch FROM relay_assignments WHERE user_id = ? AND relay_host_id = ?`, [
          identity.userId,
          HOST
        ])
      )[0]?.assignment_epoch
    )
  const devicesOf = async (identity: { userId: string }) =>
    (
      await raw.query(`SELECT relay_device_id FROM relay_devices WHERE user_id = ? AND relay_host_id = ?`, [
        identity.userId,
        HOST
      ])
    ).map((row) => row.relay_device_id)
  return {
    raw,
    edge,
    relay,
    statements,
    addDevice,
    rowEpoch,
    devicesOf,
    counterLines,
    config,
    now: () => now,
    advance: (ms: number) => (now += ms)
  }
}

// The first account moves onto the edge, then the machine switches to the second account, which
// moves onto the same object (conflict at the same epoch, re-minted above), then switches back.
async function switchedAway(frontDoorUrls?: ReadonlySet<string>) {
  const context = await setup(frontDoorUrls)
  const route = frontDoorUrls ? { switchable: false } : undefined
  await context.addDevice(device(FIRST, 'phone-first'))
  await context.addDevice(device(SECOND, 'phone-second'))
  const first = await context.edge.moveToEdge(FIRST, 0, 'us-central1', route)
  context.advance(60 * 60_000)
  const second = await context.edge.moveToEdge(SECOND, 0, 'us-central1', route)
  expect(second.assignmentEpoch).toBeGreaterThan(first.assignmentEpoch)
  expect(context.relay.assignment?.userId).toBe(SECOND.userId)
  expect(context.relay.devices.map((row) => row.relay_device_id)).toEqual(['phone-second'])
  // The second account then goes idle (the machine switched back): past EDGE_STICKY_HOLDER_LIVE_MS.
  context.advance(EDGE_STICKY_HOLDER_LIVE_MS + 60 * 60_000)
  context.relay.pushes.length = 0
  return { ...context, first, second, route }
}

describe('edge account switch on one machine (plain edge)', () => {
  it('a first ask after a long gap answers the row as before; the re-ask reclaims the object with a wiped push', async () => {
    const { edge, relay, first, second, rowEpoch, devicesOf, advance } = await switchedAway()
    // Outside the check window: exactly today's sticky answer (the edge would refuse it).
    const stuck = await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(stuck.assignmentEpoch).toBe(first.assignmentEpoch)
    expect(relay.accepts(FIRST, stuck.assignmentEpoch)).toBe(false)
    expect(relay.pushes).toEqual([])
    // The desktop re-asks within seconds after the edge's 4409: the edge answers its own epoch.
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(reclaimed.assignmentEpoch).toBe(second.assignmentEpoch + 1)
    expect(reclaimed.cellUrl).toBe(EDGE_URL)
    expect(shape(relay.pushes)).toEqual([probe(FIRST, first.assignmentEpoch), [FIRST.userId, reclaimed.assignmentEpoch, []]])
    expect(relay.pushes[1]).toMatchObject({
      userId: FIRST.userId,
      relayHostId: HOST,
      cellId: EDGE_CELL_ID,
      assignmentEpoch: reclaimed.assignmentEpoch,
      devices: []
    })
    // The second account's data is gone from the object; the first's stale Postgres set is removed.
    expect(relay.devices).toEqual([])
    expect(relay.accepts(FIRST, reclaimed.assignmentEpoch)).toBe(true)
    expect(await rowEpoch(FIRST)).toBe(reclaimed.assignmentEpoch)
    expect(await devicesOf(FIRST)).toEqual([])
    // The other account's Postgres rows are untouched.
    expect(await devicesOf(SECOND)).toEqual(['phone-second'])
    expect(await rowEpoch(SECOND)).toBe(second.assignmentEpoch)
    // Settled: the next re-ask is verified by the edge (unchanged), and not pushed again soon.
    advance(5_000)
    const again = await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(again.assignmentEpoch).toBe(reclaimed.assignmentEpoch)
    // Read at epoch 1 (stale: the edge is at the row's epoch), then whose: the row's epoch, unchanged.
    expect(shape(relay.pushes.slice(2))).toEqual([probe(FIRST, 1), probe(FIRST, reclaimed.assignmentEpoch)])
    advance(5_000)
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(relay.pushes).toHaveLength(4)
  })

  it('switching to the second account again reclaims for it, the same way (no loop without asks)', async () => {
    const { edge, relay, advance } = await switchedAway()
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(EDGE_STICKY_HOLDER_LIVE_MS + 60 * 60_000)
    await edge.moveToEdge(SECOND, 0, 'us-central1')
    advance(5_000)
    const back = await edge.moveToEdge(SECOND, 0, 'us-central1')
    expect(back.assignmentEpoch).toBe(reclaimed.assignmentEpoch + 1)
    expect(relay.accepts(SECOND, back.assignmentEpoch)).toBe(true)
    // Each switch back: one check push, one reclaim push.
    expect(relay.pushes).toHaveLength(4)
  })

  it('stays above the map floor', async () => {
    const { edge, advance, second } = await switchedAway()
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, second.assignmentEpoch + 40, 'us-central1')
    expect(reclaimed.assignmentEpoch).toBe(second.assignmentEpoch + 41)
  })

  it('re-mints above an epoch the object holds beyond the other row (stale answer), still wiping', async () => {
    const { edge, relay, advance, rowEpoch } = await switchedAway()
    // A push of the second account that landed without its row committing.
    relay.assignment = { userId: SECOND.userId, cellId: EDGE_CELL_ID, assignmentEpoch: 50 }
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(reclaimed.assignmentEpoch).toBe(51)
    expect(shape(relay.pushes)).toEqual([probe(FIRST, 1), [FIRST.userId, 51, []]])
    expect(relay.accepts(FIRST, 51)).toBe(true)
    expect(await rowEpoch(FIRST)).toBe(51)
  })

  it('a regionless keep-only ask reclaims too, writing no region', async () => {
    const { edge, relay, advance, raw } = await switchedAway()
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    const before = await raw.query(`SELECT * FROM relay_edge_host_regions WHERE user_id = ?`, [FIRST.userId])
    const reclaimed = await edge.moveToEdge(FIRST, 0, undefined, undefined, { keepOnly: true })
    expect(relay.accepts(FIRST, reclaimed.assignmentEpoch)).toBe(true)
    expect(await raw.query(`SELECT * FROM relay_edge_host_regions WHERE user_id = ?`, [FIRST.userId])).toEqual(before)
  })
})

describe('edge sticky ask checked against the edge', () => {
  it('outside the window: no extra read, no push, the stored epoch', async () => {
    const { edge, relay, statements, advance } = await setup()
    const first = await edge.moveToEdge(FIRST, 0, 'us-central1')
    relay.pushes.length = 0
    advance(EDGE_DISPLACED_CHECK_WINDOW_MS + 1)
    statements.length = 0
    const again = await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(again.assignmentEpoch).toBe(first.assignmentEpoch)
    expect(relay.pushes).toEqual([])
    expect(statements.some((sql) => sql.includes('FROM relay_edge_host_regions r'))).toBe(false)
  })

  it('inside the window: one device-less push the edge answers unchanged; nothing read, not pushed again soon', async () => {
    const { edge, relay, statements, advance, devicesOf } = await setup()
    const first = await edge.moveToEdge(FIRST, 0, 'us-central1')
    const devicesBefore = relay.devices
    relay.pushes.length = 0
    advance(5_000)
    statements.length = 0
    const again = await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(again.assignmentEpoch).toBe(first.assignmentEpoch)
    expect(shape(relay.pushes)).toEqual([probe(FIRST, first.assignmentEpoch)])
    expect(relay.devices).toBe(devicesBefore)
    expect(statements.some((sql) => sql.includes('FROM relay_edge_host_regions r'))).toBe(false)
    expect(await devicesOf(FIRST)).toEqual([])
    advance(5_000)
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(relay.pushes).toHaveLength(1)
    advance(EDGE_STICKY_VERIFIED_TTL_MS)
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(relay.pushes).toHaveLength(2)
  })

  it('never re-pushes while an export by this director may be mid-leave; checks again once its freeze is over', async () => {
    const { edge, relay, advance } = await setup()
    const first = await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    expect(await edge.leaveEdge(FIRST)).toBe(true)
    relay.pushes.length = 0
    advance(5_000)
    expect((await edge.moveToEdge(FIRST, 0, 'us-central1')).assignmentEpoch).toBe(first.assignmentEpoch)
    expect(relay.pushes).toEqual([])
    expect(relay.frozen).toBe(true)
    advance(EDGE_EXPORT_FREEZE_MS)
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(shape(relay.pushes)).toEqual([probe(FIRST, first.assignmentEpoch)])
  })

  it('never re-pushes a row holding a migration lease or with a switch pending', async () => {
    for (const inFlight of ['lease', 'pending'] as const) {
      const { edge, relay, raw, advance } = await setup()
      await edge.moveToEdge(FIRST, 0, 'us-central1')
      await raw.query(
        inFlight === 'lease'
          ? `UPDATE relay_assignments SET migration_leases = 1 WHERE user_id = ?`
          : `UPDATE relay_edge_host_regions SET pending_epoch = 99 WHERE user_id = ?`,
        [FIRST.userId]
      )
      relay.pushes.length = 0
      advance(5_000)
      await edge.moveToEdge(FIRST, 0, 'us-central1')
      expect(relay.pushes).toEqual([])
    }
  })

  it('reclaims above an epoch only the edge holds (a push whose move rolled back), wiping', async () => {
    const { edge, relay, advance, rowEpoch } = await setup()
    const first = await edge.moveToEdge(FIRST, 0, 'us-central1')
    relay.assignment = { userId: FIRST.userId, cellId: EDGE_CELL_ID, assignmentEpoch: 40 }
    relay.pushes.length = 0
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(reclaimed.assignmentEpoch).toBe(41)
    expect(shape(relay.pushes)).toEqual([probe(FIRST, first.assignmentEpoch), [FIRST.userId, 41, []]])
    expect(relay.accepts(FIRST, 41)).toBe(true)
    expect(await rowEpoch(FIRST)).toBe(41)
  })

  it('another account whose edge row is older than this one is not a switch', async () => {
    const { edge, relay, advance } = await switchedAway()
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1')
    relay.pushes.length = 0
    advance(5_000)
    expect((await edge.moveToEdge(FIRST, 0, 'us-central1')).assignmentEpoch).toBe(reclaimed.assignmentEpoch)
    expect(shape(relay.pushes)).toEqual([probe(FIRST, 1), probe(FIRST, reclaimed.assignmentEpoch)])
    expect(relay.accepts(FIRST, reclaimed.assignmentEpoch)).toBe(true)
  })

  it('another account whose row has left the edge, or has no region record, still holding the object: reclaimed', async () => {
    for (const leftBy of ['cell', 'region'] as const) {
      const { edge, relay, raw, advance, second } = await switchedAway()
      await raw.query(
        leftBy === 'cell'
          ? `UPDATE relay_assignments SET cell_id = 'production-gce-c3' WHERE user_id = ?`
          : `DELETE FROM relay_edge_host_regions WHERE user_id = ?`,
        [SECOND.userId]
      )
      await edge.moveToEdge(FIRST, 0, 'us-central1')
      advance(5_000)
      const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1')
      expect(reclaimed.assignmentEpoch).toBe(second.assignmentEpoch + 1)
      expect(relay.accepts(FIRST, reclaimed.assignmentEpoch)).toBe(true)
      expect(relay.devices).toEqual([])
    }
  })
})

describe('edge account switch on one machine (front doors)', () => {
  const doors = new Set([DOOR])

  it('reclaims on the re-ask, keeping the recorded origin on a non-switchable ask', async () => {
    const { edge, relay, raw, advance, first, second } = await switchedAway(doors)
    const route = { switchable: false, frontDoor: DOOR }
    const stuck = await edge.moveToEdge(FIRST, 0, 'us-central1', route)
    expect(stuck.assignmentEpoch).toBe(first.assignmentEpoch)
    expect(relay.pushes).toEqual([])
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1', route)
    expect(reclaimed.assignmentEpoch).toBe(second.assignmentEpoch + 1)
    expect(reclaimed.cellUrl).toBe(EDGE_URL)
    expect(shape(relay.pushes)).toEqual([probe(FIRST, first.assignmentEpoch), [FIRST.userId, reclaimed.assignmentEpoch, []]])
    expect(relay.accepts(FIRST, reclaimed.assignmentEpoch)).toBe(true)
    const [record] = await raw.query(`SELECT cell_url, pending_epoch FROM relay_edge_host_regions WHERE user_id = ?`, [
      FIRST.userId
    ])
    expect(record).toMatchObject({ cell_url: null, pending_epoch: null })
  })

  it('a switchable ask takes the route origin with the reclaim', async () => {
    const { edge, relay, advance } = await switchedAway(doors)
    await edge.moveToEdge(FIRST, 0, 'us-central1', { switchable: false })
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1', { switchable: true, frontDoor: DOOR })
    expect(reclaimed.cellUrl).toBe(DOOR)
    expect(relay.accepts(FIRST, reclaimed.assignmentEpoch)).toBe(true)
  })

  it('a pending switch left behind is superseded above its epoch, with a wiped push (not a device-less one)', async () => {
    const { edge, relay, raw, advance, second } = await switchedAway(doors)
    await edge.moveToEdge(FIRST, 0, 'us-central1', { switchable: false })
    await raw.query(`UPDATE relay_edge_host_regions SET pending_epoch = ?, pending_cell_url = ? WHERE user_id = ?`, [
      second.assignmentEpoch + 5,
      DOOR,
      FIRST.userId
    ])
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1', { switchable: false })
    expect(reclaimed.assignmentEpoch).toBe(second.assignmentEpoch + 6)
    expect(relay.pushes).toHaveLength(1)
    expect(relay.pushes[0]?.devices).toEqual([])
    const [record] = await raw.query(`SELECT pending_epoch FROM relay_edge_host_regions WHERE user_id = ?`, [FIRST.userId])
    expect(record?.pending_epoch).toBeNull()
  })

  it('a pending switch is checked however old the last ask of the row is', async () => {
    const { edge, relay, raw, advance, second } = await switchedAway(doors)
    await raw.query(`UPDATE relay_edge_host_regions SET pending_epoch = ?, pending_cell_url = ? WHERE user_id = ?`, [
      second.assignmentEpoch + 5,
      DOOR,
      FIRST.userId
    ])
    advance(60 * 60_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1', { switchable: false })
    expect(reclaimed.assignmentEpoch).toBe(second.assignmentEpoch + 6)
    expect(relay.pushes).toHaveLength(1)
    expect(relay.pushes[0]?.devices).toEqual([])
    expect(relay.accepts(FIRST, reclaimed.assignmentEpoch)).toBe(true)
  })

  it('one account: the sticky front-door ask keeps its origin; the edge only verifies it', async () => {
    const { edge, relay, advance } = await setup(doors)
    const first = await edge.moveToEdge(FIRST, 0, 'us-central1', { switchable: true, frontDoor: DOOR })
    relay.pushes.length = 0
    advance(5_000)
    const again = await edge.moveToEdge(FIRST, 0, 'us-central1', { switchable: false })
    expect(again).toMatchObject({ assignmentEpoch: first.assignmentEpoch, cellUrl: DOOR })
    expect(shape(relay.pushes)).toEqual([probe(FIRST, first.assignmentEpoch)])
  })
})

describe('edge account switch guards', () => {
  it('another account that asked within EDGE_STICKY_HOLDER_LIVE_MS may be live too: no reclaim (no ping-pong)', async () => {
    const { edge, relay, advance, first } = await switchedAway()
    await edge.moveToEdge(SECOND, 0, 'us-central1')
    relay.pushes.length = 0
    advance(5_000)
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    const again = await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(again.assignmentEpoch).toBe(first.assignmentEpoch)
    // Checked, and the edge says another placement holds it, but that account is live.
    expect(shape(relay.pushes)).toEqual([probe(FIRST, first.assignmentEpoch)])
    expect(relay.assignment?.userId).toBe(SECOND.userId)
    advance(EDGE_STICKY_HOLDER_LIVE_MS)
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(reclaimed.assignmentEpoch).toBeGreaterThan(first.assignmentEpoch)
    expect(relay.assignment?.userId).toBe(FIRST.userId)
  })

  it('a connected holder that asked 50 minutes ago is not reclaimed', async () => {
    const { edge, relay, advance, first } = await switchedAway()
    // The second account's desktop is connected: it asked at its last hourly refresh.
    await edge.moveToEdge(SECOND, 0, 'us-central1')
    advance(50 * 60_000)
    relay.pushes.length = 0
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    expect((await edge.moveToEdge(FIRST, 0, 'us-central1')).assignmentEpoch).toBe(first.assignmentEpoch)
    expect(relay.assignment?.userId).toBe(SECOND.userId)
    expect(relay.devices.map((row) => row.relay_device_id)).toEqual(['phone-second'])
  })

  it('an object behind this row held by another account that is not live: held, then reclaimed with a wipe (no push at the row epoch)', async () => {
    const { edge, relay, raw, advance, rowEpoch } = await setup()
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    await raw.query(`UPDATE relay_assignments SET assignment_epoch = 3 WHERE user_id = ?`, [FIRST.userId])
    // The object restarted under an earlier account at epoch 2 and holds that account's devices.
    relay.assignment = { userId: SECOND.userId, cellId: EDGE_CELL_ID, assignmentEpoch: 2 }
    relay.devices = [device(SECOND, 'phone-second')]
    relay.pushes.length = 0
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(reclaimed.assignmentEpoch).toBe(4)
    expect(shape(relay.pushes)).toEqual([probe(FIRST, 1), [FIRST.userId, 4, []]])
    expect(relay.devices).toEqual([])
    expect(relay.accepts(FIRST, 4)).toBe(true)
    expect(await rowEpoch(FIRST)).toBe(4)
  })

  it("another director's export is not seen here: its freeze is lifted by the verify push (it ends within 30 s anyway)", async () => {
    const { edge, relay, advance } = await setup()
    const first = await edge.moveToEdge(FIRST, 0, 'us-central1')
    // Frozen by an export this director did not make.
    relay.frozen = true
    relay.pushes.length = 0
    advance(5_000)
    expect((await edge.moveToEdge(FIRST, 0, 'us-central1')).assignmentEpoch).toBe(first.assignmentEpoch)
    expect(shape(relay.pushes)).toEqual([probe(FIRST, first.assignmentEpoch)])
    expect(relay.frozen).toBe(false)
  })

  it('verify pushes in flight are capped apart from the locked-call slots moves use', async () => {
    const { edge, relay, advance, counterLines } = await setup()
    const first = await edge.moveToEdge(FIRST, 0, 'us-central1')
    // Every verify slot is taken (slow edge): the check is skipped, nothing is pushed.
    const slots = edge as unknown as { verifyCalls: number; lockedCalls: number }
    slots.verifyCalls = EDGE_STICKY_VERIFY_CONCURRENCY
    relay.pushes.length = 0
    advance(5_000)
    expect((await edge.moveToEdge(FIRST, 0, 'us-central1')).assignmentEpoch).toBe(first.assignmentEpoch)
    expect(relay.pushes).toEqual([])
    // A real move still goes out: it does not share those slots.
    expect(slots.lockedCalls).toBe(0)
    const moved = await edge.moveToEdge(SECOND, 0, 'us-central1')
    expect(relay.accepts(SECOND, moved.assignmentEpoch)).toBe(true)
    slots.verifyCalls = 0
    advance(60_000)
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(counterLines()[0]).toMatchObject({ budget_skip: 1 })
  })

  it('a pending switch reclaims with a wiped push even while the other account is live', async () => {
    const doors = new Set([DOOR])
    const { edge, relay, raw, advance } = await switchedAway(doors)
    const live = await edge.moveToEdge(SECOND, 0, 'us-central1', { switchable: false })
    await raw.query(`UPDATE relay_edge_host_regions SET pending_epoch = ?, pending_cell_url = ? WHERE user_id = ?`, [
      live.assignmentEpoch + 5,
      DOOR,
      FIRST.userId
    ])
    relay.pushes.length = 0
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1', { switchable: false })
    expect(reclaimed.assignmentEpoch).toBe(live.assignmentEpoch + 6)
    expect(relay.pushes).toHaveLength(1)
    expect(relay.pushes[0]?.devices).toEqual([])
    expect(relay.devices).toEqual([])
  })

  it('at most EDGE_STICKY_VERIFY_PER_SECOND checks per second per director', async () => {
    const { edge, relay, advance } = await switchedAway()
    // The other account is live, so every check answers stale and nothing is reclaimed or cached.
    await edge.moveToEdge(SECOND, 0, 'us-central1')
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    relay.pushes.length = 0
    for (let i = 0; i < EDGE_STICKY_VERIFY_PER_SECOND + 5; i += 1) {
      await edge.moveToEdge(FIRST, 0, 'us-central1')
    }
    expect(relay.pushes).toHaveLength(EDGE_STICKY_VERIFY_PER_SECOND)
    advance(1_000)
    relay.pushes.length = 0
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(relay.pushes).toHaveLength(1)
  })
})

describe('ORCA_RELAY_EDGE_STICKY_VERIFY', () => {
  it('off: an in-window sticky ask of a switched host pushes and reclaims exactly as before', async () => {
    const context = await setup(undefined, false)
    await context.addDevice(device(SECOND, 'phone-second'))
    const first = await context.edge.moveToEdge(FIRST, 0, 'us-central1')
    context.advance(60 * 60_000)
    const second = await context.edge.moveToEdge(SECOND, 0, 'us-central1')
    context.advance(2 * 60 * 60_000)
    // The other account's row left the edge: the earlier comparison cannot see it.
    await context.raw.query(`UPDATE relay_assignments SET cell_id = 'production-gce-c3' WHERE user_id = ?`, [SECOND.userId])
    context.relay.pushes.length = 0
    await context.edge.moveToEdge(FIRST, 0, 'us-central1')
    context.advance(5_000)
    expect((await context.edge.moveToEdge(FIRST, 0, 'us-central1')).assignmentEpoch).toBe(first.assignmentEpoch)
    expect(context.relay.pushes).toEqual([])
    expect(context.relay.assignment?.assignmentEpoch).toBe(second.assignmentEpoch)
    expect(context.counterLines()).toEqual([])
  })

  it('logs outcome counts once a minute, aggregates only', async () => {
    const { edge, advance, counterLines } = await setup()
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(counterLines()).toEqual([])
    advance(EDGE_STICKY_VERIFIED_TTL_MS)
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    const [line] = counterLines()
    expect(line).toEqual({
      event: 'orca_relay_edge_sticky_verify',
      unchanged: 1,
      applied: 0,
      reclaim_wipe: 0,
      live_other_skip: 0,
      leave_skip: 0,
      budget_skip: 0,
      edge_unreachable: 0
    })
    expect(JSON.stringify(line)).not.toContain(HOST)
  })
})

describe('the edge read by probes that cannot change a placement', () => {
  it('a healthy host whose probe times out is answered as today and nothing changes', async () => {
    const { edge, relay, raw, advance, addDevice, devicesOf, rowEpoch } = await setup()
    await addDevice(device(FIRST, 'phone-first'))
    const first = await edge.moveToEdge(FIRST, 0, 'us-central1')
    const before = await raw.query(`SELECT * FROM relay_edge_host_regions WHERE user_id = ?`, [FIRST.userId])
    relay.down = true
    advance(5_000)
    expect((await edge.moveToEdge(FIRST, 0, 'us-central1')).assignmentEpoch).toBe(first.assignmentEpoch)
    relay.down = false
    expect(relay.devices.map((row) => row.relay_device_id)).toEqual(['phone-first'])
    expect(await devicesOf(FIRST)).toEqual(['phone-first'])
    expect(await raw.query(`SELECT * FROM relay_edge_host_regions WHERE user_id = ?`, [FIRST.userId])).toEqual(before)
    // The next re-ask reads it again and finds it healthy: no wipe, ever.
    advance(5_000)
    relay.pushes.length = 0
    expect((await edge.moveToEdge(FIRST, 0, 'us-central1')).assignmentEpoch).toBe(first.assignmentEpoch)
    expect(shape(relay.pushes)).toEqual([probe(FIRST, 1)])
    expect(relay.devices.map((row) => row.relay_device_id)).toEqual(['phone-first'])
    expect(await rowEpoch(FIRST)).toBe(first.assignmentEpoch)
  })

  it('an empty object: the epoch-1 probe applies with no host data, then a wiped reclaim', async () => {
    const { edge, relay, advance, rowEpoch } = await setup()
    const first = await edge.moveToEdge(FIRST, 0, 'us-central1')
    relay.assignment = null
    relay.devices = []
    relay.pushes.length = 0
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(reclaimed.assignmentEpoch).toBe(first.assignmentEpoch + 1)
    expect(shape(relay.pushes)).toEqual([probe(FIRST, 1), [FIRST.userId, first.assignmentEpoch + 1, []]])
    expect(relay.accepts(FIRST, reclaimed.assignmentEpoch)).toBe(true)
    expect(await rowEpoch(FIRST)).toBe(reclaimed.assignmentEpoch)
  })

  it('epoch 1: this placement verifies; another account at 1 is held; the edge at 1 under a newer row is wiped', async () => {
    // This row at 1, the edge at 1: verified by the probe alone.
    {
      const { edge, relay, advance } = await setup()
      expect((await edge.moveToEdge(FIRST, 0, 'us-central1')).assignmentEpoch).toBe(1)
      relay.pushes.length = 0
      advance(5_000)
      await edge.moveToEdge(FIRST, 0, 'us-central1')
      expect(shape(relay.pushes)).toEqual([probe(FIRST, 1)])
    }
    // This row at 1, another account at 1 on the edge that asked just now: held, nothing reclaimed.
    {
      const { edge, relay, raw, advance, now } = await setup()
      await edge.moveToEdge(FIRST, 0, 'us-central1')
      relay.assignment = { userId: SECOND.userId, cellId: EDGE_CELL_ID, assignmentEpoch: 1 }
      await raw.query(
        `INSERT INTO relay_assignments
         (user_id, relay_host_id, cell_id, assignment_epoch, lease_expires_at, last_activity_at, reserved_controls,
          reserved_splices, reserved_invites, pending_installs, pending_confirmations, migration_leases)
         VALUES (?, ?, ?, 1, ?, ?, 0, 0, 0, 0, 0, 0)`,
        [SECOND.userId, HOST, EDGE_CELL_ID, now() + 60_000, now()]
      )
      await raw.query(
        `INSERT INTO relay_edge_host_regions (user_id, relay_host_id, region, recorded_at) VALUES (?, ?, 'us-central1', ?)`,
        [SECOND.userId, HOST, now()]
      )
      relay.pushes.length = 0
      advance(5_000)
      expect((await edge.moveToEdge(FIRST, 0, 'us-central1')).assignmentEpoch).toBe(1)
      expect(shape(relay.pushes)).toEqual([probe(FIRST, 1)])
      expect(relay.assignment?.userId).toBe(SECOND.userId)
    }
    // This row at 5, the edge back at 1, this placement (its own leftover: wiped) or another account
    // with no recent ask (held, then reclaimed): either way a wiped reclaim, never the row's epoch.
    for (const holder of [FIRST, SECOND]) {
      const { edge, relay, raw, advance } = await setup()
      await edge.moveToEdge(FIRST, 0, 'us-central1')
      await raw.query(`UPDATE relay_assignments SET assignment_epoch = 5 WHERE user_id = ?`, [FIRST.userId])
      relay.assignment = { userId: holder.userId, cellId: EDGE_CELL_ID, assignmentEpoch: 1 }
      relay.devices = [device(holder, 'phone')]
      relay.pushes.length = 0
      advance(5_000)
      const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1')
      expect(reclaimed.assignmentEpoch).toBe(6)
      // Never the row's own epoch without devices over an older object.
      expect(shape(relay.pushes)).toEqual([probe(FIRST, 1), [FIRST.userId, 6, []]])
      expect(relay.devices).toEqual([])
    }
  })

  it('a row without a region record (keep-only asks write none) is checked too', async () => {
    const { edge, relay, raw, advance } = await switchedAway()
    await raw.query(`DELETE FROM relay_edge_host_regions WHERE user_id = ?`, [FIRST.userId])
    await edge.moveToEdge(FIRST, 0, 'us-central1', undefined, { keepOnly: true })
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1', undefined, { keepOnly: true })
    expect(relay.accepts(FIRST, reclaimed.assignmentEpoch)).toBe(true)
  })

  it('two directors verifying at once reclaim once; the other verdict is stale and answers the new epoch', async () => {
    const context = await switchedAway()
    const other = new EdgeAssignments(context.raw, context.config, () => context.now(), context.relay)
    await context.edge.moveToEdge(FIRST, 0, 'us-central1')
    context.advance(5_000)
    context.relay.pushes.length = 0
    const [a, b] = await Promise.all([
      context.edge.moveToEdge(FIRST, 0, 'us-central1'),
      other.moveToEdge(FIRST, 0, 'us-central1')
    ])
    expect(a.assignmentEpoch).toBe(b.assignmentEpoch)
    expect(context.relay.accepts(FIRST, a.assignmentEpoch)).toBe(true)
    expect(context.relay.pushes.filter((push) => push.devices !== undefined)).toHaveLength(1)
  })

  it('a verdict made stale by a concurrent move is not applied', async () => {
    const { edge, relay, raw, advance, rowEpoch } = await switchedAway()
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    // While the probe is out, another director moves this row to a newer placement it pushed itself.
    const assign = relay.assign.bind(relay)
    relay.assign = async (body) => {
      const result = await assign(body)
      relay.assign = assign
      await raw.query(`UPDATE relay_assignments SET assignment_epoch = 40 WHERE user_id = ?`, [FIRST.userId])
      relay.assignment = { userId: FIRST.userId, cellId: EDGE_CELL_ID, assignmentEpoch: 40 }
      return result
    }
    relay.pushes.length = 0
    const answer = await edge.moveToEdge(FIRST, 0, 'us-central1')
    expect(answer.assignmentEpoch).toBe(40)
    expect(await rowEpoch(FIRST)).toBe(40)
    expect(relay.pushes.filter((push) => push.devices !== undefined)).toEqual([])
    expect(relay.accepts(FIRST, 40)).toBe(true)
  })

  it('a live account holding an object behind a stale row is not reclaimed', async () => {
    const { edge, relay, raw, advance, now } = await setup()
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    // This account's row is stale at 5; the object was erased and another account, live, took it at 2.
    await raw.query(`UPDATE relay_assignments SET assignment_epoch = 5 WHERE user_id = ?`, [FIRST.userId])
    relay.assignment = { userId: SECOND.userId, cellId: EDGE_CELL_ID, assignmentEpoch: 2 }
    relay.devices = [device(SECOND, 'phone-second')]
    await raw.query(
      `INSERT INTO relay_assignments
       (user_id, relay_host_id, cell_id, assignment_epoch, lease_expires_at, last_activity_at, reserved_controls,
        reserved_splices, reserved_invites, pending_installs, pending_confirmations, migration_leases)
       VALUES (?, ?, ?, 2, ?, ?, 0, 0, 0, 0, 0, 0)`,
      [SECOND.userId, HOST, EDGE_CELL_ID, now() + 60_000, now()]
    )
    await raw.query(
      `INSERT INTO relay_edge_host_regions (user_id, relay_host_id, region, recorded_at) VALUES (?, ?, 'us-central1', ?)`,
      [SECOND.userId, HOST, now()]
    )
    relay.pushes.length = 0
    advance(5_000)
    expect((await edge.moveToEdge(FIRST, 0, 'us-central1')).assignmentEpoch).toBe(5)
    expect(shape(relay.pushes)).toEqual([probe(FIRST, 1)])
    expect(relay.assignment).toMatchObject({ userId: SECOND.userId, assignmentEpoch: 2 })
    expect(relay.devices.map((row) => row.relay_device_id)).toEqual(['phone-second'])
  })

  it('the object changing between the two probes is read by the second answer', async () => {
    // Equal epochs at the first probe; before the second, another account takes the object above it.
    const { edge, relay, advance, rowEpoch } = await switchedAway()
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    const reclaimed = await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    const assign = relay.assign.bind(relay)
    let calls = 0
    relay.assign = async (body) => {
      const result = await assign(body)
      calls += 1
      if (calls === 1) {
        relay.assignment = { userId: SECOND.userId, cellId: EDGE_CELL_ID, assignmentEpoch: reclaimed.assignmentEpoch + 1 }
      }
      return result
    }
    relay.pushes.length = 0
    advance(EDGE_STICKY_VERIFIED_TTL_MS)
    const answer = await edge.moveToEdge(FIRST, 0, 'us-central1')
    relay.assign = assign
    // The second probe answered stale (another account, newer): held; that account has not asked
    // within the guard's window here, so it is reclaimed above it, with a wipe.
    expect(shape(relay.pushes)).toEqual([
      probe(FIRST, 1),
      probe(FIRST, reclaimed.assignmentEpoch),
      [FIRST.userId, reclaimed.assignmentEpoch + 2, []]
    ])
    expect(answer.assignmentEpoch).toBe(reclaimed.assignmentEpoch + 2)
    expect(await rowEpoch(FIRST)).toBe(answer.assignmentEpoch)
  })

  it('the per-second budget counts edge calls, not checks', async () => {
    const { edge, relay, advance } = await switchedAway()
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    advance(5_000)
    await edge.moveToEdge(FIRST, 0, 'us-central1')
    // Each re-ask now takes two calls (stale at 1, then the row's epoch, unchanged): the cache is
    // cleared to force a fresh check every time, within one second.
    relay.pushes.length = 0
    for (let i = 0; i < EDGE_STICKY_VERIFY_PER_SECOND; i += 1) {
      ;(edge as unknown as { stickyVerified: Map<string, unknown> }).stickyVerified.clear()
      await edge.moveToEdge(FIRST, 0, 'us-central1')
    }
    expect(relay.pushes.length).toBeLessThanOrEqual(EDGE_STICKY_VERIFY_PER_SECOND)
  })
})
