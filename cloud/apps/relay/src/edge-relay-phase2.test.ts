import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RelayConfig } from './config.js'
import { openInMemoryRelayDatabase, type RelayDatabase } from './database.js'
import {
  EdgeAdminUnavailableError,
  type EdgeAdmin,
  type EdgeAssignBody,
  type EdgeDeviceRow
} from './edge-admin-client.js'
import {
  EDGE_CELL_ID,
  EDGE_EXPORT_SKIP_AFTER_MS,
  EdgeAssignments,
  edgeCohortBucketPermille,
  type EdgeRelayConfig
} from './edge-relay.js'
import type { EdgeControlFlags } from './edge-relay-control.js'
import { parseIpCountryTable } from './ip-country.js'

const fakes = vi.hoisted(() => ({
  verifyRelayToken: vi.fn(async (token: string) => ({ sub: 'user-1', relayHostId: token }))
}))

vi.mock('./relay-token-verifier.js', () => ({
  createRelayTokenVerifier: () => fakes.verifyRelayToken,
  readBearer: (value: string | undefined) => value?.replace(/^Bearer /, '') ?? null
}))

import { createRelayApp } from './app.js'

const EDGE_URL = 'https://edge.relay.example.test'
const HOST = 'edgecohorthost01'
const USER = 'user-1'

const databases: RelayDatabase[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const database of databases.splice(0)) await database.close()
})

function config(): RelayConfig {
  return {
    port: 8080,
    publicUrl: 'https://relay.example.test',
    cellUrl: 'https://relay.example.test',
    region: 'us-central1',
    authIssuer: 'https://auth.example.test',
    authAudience: 'orca-relay',
    jwksUrl: 'https://auth.example.test/jwks',
    assignmentSigningKey: new TextEncoder().encode('assignment-key-with-at-least-32-bytes'),
    role: 'director',
    cellId: 'director',
    cells: [],
    adminAudience: 'https://relay.example.test/v1/admin/drain',
    deployServiceAccount: 'deploy@example.test',
    runtimeServiceAccount: 'runtime@example.test',
    adminJwksUrl: 'https://auth.example.test/jwks',
    databasePoolMax: 3,
    publicAssignmentsEnabled: true,
    regionalPlacementEnabled: true,
    publicAssignmentConcurrency: 2,
    publicAssignmentQueueMax: 128,
    publicAssignmentWaitMs: 4_000,
    publicResolveConcurrency: 1,
    publicResolveWaitMs: 5_000,
    publicAssignmentRetryAfterSeconds: 5,
    dataDir: './data'
  }
}

function device(id: string, extra: Partial<EdgeDeviceRow> = {}): EdgeDeviceRow {
  return {
    user_id: USER,
    relay_host_id: HOST,
    relay_device_id: id,
    current_hash: `hash-${id}`,
    current_version: 1,
    current_expires_at: 2_000_000_000_000,
    grace_hash: null,
    grace_version: null,
    grace_expires_at: null,
    revoked_at: null,
    updated_at: 1_700_000_000_000,
    ...extra
  }
}

// The edge's rules (relay-edge object-store.ts): epochs only move forward; same epoch must be the
// same placement; export is refused while the desktop is connected.
class FakeEdge implements EdgeAdmin {
  assignment: { userId: string; cellId: string; assignmentEpoch: number } | null = null
  devices: EdgeDeviceRow[] = []
  connected = false
  down = false
  pushes: EdgeAssignBody[] = []
  exports = 0

  async assign(body: EdgeAssignBody) {
    if (this.down) throw new EdgeAdminUnavailableError('network')
    this.pushes.push(body)
    const current = this.assignment
    if (current && body.assignmentEpoch < current.assignmentEpoch) {
      return { outcome: 'stale' as const, assignmentEpoch: current.assignmentEpoch }
    }
    if (current && body.assignmentEpoch === current.assignmentEpoch) {
      if (current.cellId !== body.cellId) return { outcome: 'conflict' as const, assignmentEpoch: current.assignmentEpoch }
      if (body.devices) this.devices = body.devices
      return { outcome: 'unchanged' as const, assignmentEpoch: current.assignmentEpoch }
    }
    this.assignment = { userId: body.userId, cellId: body.cellId, assignmentEpoch: body.assignmentEpoch }
    if (body.cellId === EDGE_CELL_ID && body.devices) this.devices = body.devices
    return { outcome: 'applied' as const, assignmentEpoch: body.assignmentEpoch }
  }

  async exportHost() {
    if (this.down) throw new EdgeAdminUnavailableError('network')
    this.exports += 1
    if (this.connected) return { outcome: 'busy' as const }
    return { outcome: 'exported' as const, assignment: this.assignment, devices: this.devices }
  }

  async drain() {
    return { outcome: 'idle' as const }
  }
}

async function harness(cohort: 'host' | 'account' = 'host', extra: Partial<EdgeRelayConfig> = {}) {
  const database = await openInMemoryRelayDatabase()
  databases.push(database)
  const edgeConfig: EdgeRelayConfig = {
    cellUrl: EDGE_URL,
    rolloutPercent: 0,
    allowHosts: cohort === 'host' ? new Set([HOST]) : new Set(),
    allowUsers: cohort === 'account' ? new Set([USER]) : new Set(),
    denyHosts: new Set(),
    regions: new Set(['us-central1', 'asia-east2']),
    ...extra
  }
  const fake = new FakeEdge()
  const clock = { now: Date.now() }
  const edge = new EdgeAssignments(database, edgeConfig, () => clock.now, fake)
  await edge.ensureEdgeCell()
  const gce = {
    userId: USER,
    cellId: 'us-c1',
    cellUrl: 'https://us-c1.relay.example.test',
    region: 'us-central1' as const,
    assignmentEpoch: 9,
    leaseExpiresAt: Date.now() + 90_000
  }
  const assignments = {
    assign: vi.fn(async (identity: { relayHostId: string }) => ({ ...gce, relayHostId: identity.relayHostId })),
    resolve: vi.fn(async () => null),
    exchangeRegionCorrection: vi.fn()
  }
  const app = createRelayApp(config(), {
    store: { resolveResume: vi.fn(async () => ({ userId: USER })) } as never,
    assignments: assignments as never,
    reservePlacement: { plan: vi.fn(async () => ({ kind: 'database' })), raiseEpochFloor: vi.fn(), rowEpochFloor: () => 0 } as never,
    edgeAssignments: edge,
    drain: vi.fn(),
    ready: vi.fn(async () => true)
  })
  // `host`: another host id (default HOST); `reconnect`: the desktop's drain-path ask.
  const assign = async (region = 'us-central1', forwardedFor?: string, ask: { host?: string; reconnect?: boolean } = {}) =>
    await app.request('/v1/assign', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ask.host ?? HOST}`,
        'content-type': 'application/json',
        ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {})
      },
      body: JSON.stringify({
        v: 1,
        relayHostId: ask.host ?? HOST,
        preferredRegion: region,
        ...(ask.reconnect ? { reconnect: true } : {})
      })
    })
  const insertDevice = async (row: EdgeDeviceRow) => {
    const columns = Object.keys(row)
    await database.query(
      `INSERT INTO relay_devices (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      Object.values(row)
    )
  }
  const postgresDevices = async () =>
    (
      await database.query(
        `SELECT relay_device_id, revoked_at FROM relay_devices WHERE relay_host_id = ? ORDER BY relay_device_id`,
        [HOST]
      )
    ).map((row) => ({ id: String(row.relay_device_id), revoked: row.revoked_at === null ? null : Number(row.revoked_at) }))
  const row = async () =>
    (await database.query(`SELECT cell_id, assignment_epoch FROM relay_assignments WHERE relay_host_id = ?`, [HOST]))[0]
  const leaveCohort = () => (edgeConfig.denyHosts as Set<string>).add(HOST)
  return { database, edge, fake, clock, assignments, assign, insertDevice, postgresDevices, row, leaveCohort }
}

// Asks every 20 s (desktops retry every 2 s; failures further apart than 30 s restart the clock)
// until `ms` after the current time, expecting the 503 each time.
async function keepFailing(h: { clock: { now: number }; assign: () => Promise<Response> }, ms: number) {
  const end = h.clock.now + ms
  while (h.clock.now < end) {
    h.clock.now = Math.min(end, h.clock.now + 20_000)
    if (h.clock.now < end) { expect((await h.assign()).status).toBe(503) }
  }
}

describe('relay edge phase 2: the director moves host data with the host', () => {
  it('pushes the host and its Postgres devices before answering with the edge, with a location hint', async () => {
    const h = await harness()
    await h.insertDevice(device('phone-a'))
    const response = await h.assign('asia-east2')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
    expect(h.fake.pushes).toHaveLength(1)
    expect(h.fake.pushes[0]).toMatchObject({ cellId: EDGE_CELL_ID, assignmentEpoch: 1, locationHint: 'apac' })
    expect(h.fake.devices.map((d) => d.relay_device_id)).toEqual(['phone-a'])
    expect(h.fake.devices[0]!.current_version).toBe(1)
    // A re-ask of a host already on the edge does not push again.
    await h.assign()
    expect(h.fake.pushes).toHaveLength(1)
  })

  it('keeps the host on today\'s path, with no edge row, when the edge cannot take the push', async () => {
    const h = await harness()
    h.fake.down = true
    const response = await h.assign()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test' })
    expect(await h.row()).toBeUndefined()
  })

  it('re-mints above an epoch the edge already holds from a move that never committed', async () => {
    const h = await harness()
    h.fake.assignment = { userId: USER, cellId: 'us-c1', assignmentEpoch: 7 }
    const response = await h.assign()
    expect(await response.json()).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 8 })
    expect(await h.row()).toMatchObject({ cell_id: EDGE_CELL_ID })
    expect(Number((await h.row())!.assignment_epoch)).toBe(8)
  })

  it('takes devices back before placing the host elsewhere, then fences the edge', async () => {
    const h = await harness()
    await h.insertDevice(device('phone-a'))
    await h.insertDevice(device('phone-b'))
    await h.assign()
    // On the edge: phone-a is revoked, phone-b removed, phone-c paired.
    h.fake.devices = [device('phone-a', { revoked_at: 1_800_000_000_000 }), device('phone-c')]
    h.leaveCohort()
    const response = await h.assign()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test', assignmentEpoch: 9 })
    expect(h.fake.exports).toBe(1)
    expect(await h.postgresDevices()).toEqual([
      { id: 'phone-a', revoked: 1_800_000_000_000 },
      { id: 'phone-c', revoked: null }
    ])
    expect(h.fake.pushes.at(-1)).toEqual({ userId: USER, relayHostId: HOST, cellId: 'us-c1', assignmentEpoch: 9 })
    expect(h.fake.assignment).toMatchObject({ cellId: 'us-c1', assignmentEpoch: 9 })
  })

  it('tells the desktop to retry while it is still connected to the edge, placing nothing', async () => {
    const h = await harness()
    await h.assign()
    h.fake.connected = true
    h.leaveCohort()
    const response = await h.assign()
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('2')
    expect(h.assignments.assign).not.toHaveBeenCalled()
  })

  it('503s a leaving host while the edge export is unavailable, until it has failed for 120 s', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const skipped = () => warn.mock.calls.filter(([line]) => String(line).includes('orca_relay_edge_export_skipped'))
    const h = await harness()
    await h.insertDevice(device('phone-a'))
    await h.assign()
    // On the edge phone-a was revoked; the edge then goes down.
    h.fake.devices = [device('phone-a', { revoked_at: 1_800_000_000_000 })]
    h.fake.down = true
    h.leaveCohort()
    expect((await h.assign()).status).toBe(503)
    await keepFailing(h, EDGE_EXPORT_SKIP_AFTER_MS - 1)
    const early = await h.assign()
    expect(early.status).toBe(503)
    expect(early.headers.get('retry-after')).toBe('2')
    expect(h.assignments.assign).not.toHaveBeenCalled()
    expect(skipped()).toHaveLength(0)
    h.clock.now += 1
    const response = await h.assign()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test', assignmentEpoch: 9 })
    // The edge's revoke is unknown here: the host's Postgres devices are removed, never resurrected.
    expect(await h.postgresDevices()).toEqual([])
    expect(skipped()).toHaveLength(1)
    expect(JSON.parse(String(skipped()[0]![0]))).toEqual({
      event: 'orca_relay_edge_export_skipped',
      reason: 'relay_edge_admin_unavailable:network',
      failingForMs: EDGE_EXPORT_SKIP_AFTER_MS,
      devicesRemoved: 1
    })
  })

  it('restarts the unavailable clock after any usable export answer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await harness()
    await h.assign()
    h.leaveCohort()
    h.fake.down = true
    expect((await h.assign()).status).toBe(503)
    h.clock.now += 100_000
    // The edge answers (busy: the desktop is still connected): that is a success.
    h.fake.down = false
    h.fake.connected = true
    expect((await h.assign()).status).toBe(503)
    h.fake.down = true
    h.clock.now += 20_000
    expect((await h.assign()).status).toBe(503)
    await keepFailing(h, EDGE_EXPORT_SKIP_AFTER_MS - 1)
    expect((await h.assign()).status).toBe(503)
    h.clock.now += 1
    expect((await h.assign()).status).toBe(200)
  })

  it('does not count failures further apart than 30 s as one outage', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await harness()
    await h.assign()
    h.leaveCohort()
    h.fake.down = true
    expect((await h.assign()).status).toBe(503)
    // One old failure, then quiet for longer than the skip threshold: the next failure starts over.
    h.clock.now += EDGE_EXPORT_SKIP_AFTER_MS + 1
    expect((await h.assign()).status).toBe(503)
    await keepFailing(h, EDGE_EXPORT_SKIP_AFTER_MS - 1)
    expect((await h.assign()).status).toBe(503)
    h.clock.now += 1
    expect((await h.assign()).status).toBe(200)
  })

  it('skips the export on the first unavailable answer with a 0 ms threshold, and fences when the edge answers', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await harness('host', { exportSkipAfterMs: 0 })
    await h.insertDevice(device('phone-a'))
    await h.assign()
    h.leaveCohort()
    let exportCalls = 0
    h.fake.exportHost = async () => {
      exportCalls += 1
      throw new EdgeAdminUnavailableError('status_503')
    }
    const response = await h.assign()
    expect(response.status).toBe(200)
    expect(exportCalls).toBe(1)
    expect(await h.postgresDevices()).toEqual([])
    expect(h.fake.assignment).toMatchObject({ cellId: 'us-c1', assignmentEpoch: 9 })
  })

  it('keeps Postgres devices when the edge object holds no assignment (never pushed or erased)', async () => {
    const h = await harness()
    await h.insertDevice(device('phone-a'))
    await h.assign()
    h.fake.assignment = null
    h.fake.devices = []
    h.leaveCohort()
    expect((await h.assign()).status).toBe(200)
    expect(await h.postgresDevices()).toEqual([{ id: 'phone-a', revoked: null }])
  })

  it('refuses to write devices the edge says belong to another host', async () => {
    const h = await harness()
    await h.insertDevice(device('phone-a'))
    await h.assign()
    h.fake.devices = [device('phone-x', { relay_host_id: 'someotherhost001' })]
    h.leaveCohort()
    expect((await h.assign()).status).toBe(500)
    expect(h.assignments.assign).not.toHaveBeenCalled()
    expect(await h.postgresDevices()).toEqual([{ id: 'phone-a', revoked: null }])
  })

  it('moves every host of an allowed account (relay token sub), with no host list', async () => {
    const h = await harness('account')
    const response = await h.assign()
    expect(await response.json()).toMatchObject({ cellUrl: EDGE_URL })
    expect(h.fake.pushes[0]).toMatchObject({ userId: USER, relayHostId: HOST })
  })

  it('with mode off or down, sends no new host to the edge', async () => {
    for (const mode of ['off', 'down'] as const) {
      const h = await harness('host', { control: () => ({ mode }) })
      expect(await (await h.assign()).json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test' })
      expect(h.fake.pushes).toHaveLength(0)
      expect(await h.row()).toBeUndefined()
    }
  })

  it('with mode off, moves hosts on the edge off normally: export, place, fence', async () => {
    const flags: EdgeControlFlags = { mode: 'on' }
    const h = await harness('host', { control: () => flags })
    await h.insertDevice(device('phone-a'))
    expect(await (await h.assign()).json()).toMatchObject({ cellUrl: EDGE_URL })
    h.fake.devices = [device('phone-a', { revoked_at: 1_800_000_000_000 })]
    flags.mode = 'off'
    expect(await (await h.assign()).json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test' })
    // The edge's revoke carries over.
    expect(h.fake.exports).toBe(1)
    expect(await h.postgresDevices()).toEqual([{ id: 'phone-a', revoked: 1_800_000_000_000 }])
    expect(h.fake.assignment).toMatchObject({ cellId: 'us-c1', assignmentEpoch: 9 })
  })

  it('with mode down, skips the export at once, removes the Postgres devices, and fences once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const flags: EdgeControlFlags = { mode: 'on' }
    const h = await harness('host', { control: () => flags })
    await h.insertDevice(device('phone-a'))
    await h.insertDevice(device('phone-b'))
    await h.assign()
    // phone-a was revoked on the edge, which then died; Postgres still holds it live.
    h.fake.devices = [device('phone-a', { revoked_at: 1_800_000_000_000 })]
    h.fake.down = true
    flags.mode = 'down'
    const assign = vi.spyOn(h.fake, 'assign')
    const response = await h.assign()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test', assignmentEpoch: 9 })
    expect(h.fake.exports).toBe(0)
    expect(await h.postgresDevices()).toEqual([])
    const skipped = warn.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .filter((line) => line.event === 'orca_relay_edge_export_skipped')
    expect(skipped).toEqual([{ event: 'orca_relay_edge_export_skipped', reason: 'mode_down', devicesRemoved: 2 }])
    // One fence try, recorded for the sweep to retry.
    expect(assign).toHaveBeenCalledTimes(1)
    const pending = await h.database.query(`SELECT cell_id, assignment_epoch FROM relay_edge_fence_pending`)
    expect(pending.map((row) => [String(row.cell_id), Number(row.assignment_epoch)])).toEqual([['us-c1', 9]])
  })

  it('does not touch the edge for hosts that were never on it', async () => {
    const h = await harness()
    h.leaveCohort()
    expect((await h.assign()).status).toBe(200)
    expect(h.fake.exports).toBe(0)
    expect(h.fake.pushes).toHaveLength(0)
  })
})

describe('relay edge: a connected host that leaves the cohort with mode on stays on the edge', () => {
  const CHINA = '192.0.2.200'
  const ipCountry = parseIpCountryTable('192.0.2.0,192.0.2.255,CN\n')

  // In the cohort by rollout (no allow list), so exclusion and a rollout decrease both apply.
  async function excludable(flags: EdgeControlFlags) {
    return await harness('host', { allowHosts: new Set(), control: () => flags, ipCountry })
  }

  it('answers an excluded, connected host with its edge assignment (no 503, nothing pushed or placed)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const flags: EdgeControlFlags = { mode: 'on', rolloutPermille: 1000 }
    const h = await excludable(flags)
    expect(await (await h.assign()).json()).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
    const pushes = h.fake.pushes.length
    h.fake.connected = true
    flags.regionExcludeCountries = { 'us-central1': ['CN'] }
    for (let ask = 0; ask < 3; ask += 1) {
      const response = await h.assign('us-central1', CHINA)
      expect(response.status).toBe(200)
      const body = (await response.json()) as Record<string, unknown>
      expect(body).toMatchObject({ v: 1, cellUrl: EDGE_URL, assignmentEpoch: 1 })
      expect(typeof body.lease).toBe('string')
    }
    expect(h.fake.pushes).toHaveLength(pushes)
    expect(h.assignments.assign).not.toHaveBeenCalled()
    expect(await h.row()).toMatchObject({ cell_id: EDGE_CELL_ID })
    const deferred = warn.mock.calls
      .map(([line]) => { try { return JSON.parse(String(line)) as Record<string, unknown> } catch { return {} } })
      .filter((event) => event.event === 'orca_relay_edge_leave_deferred')
    expect(deferred).toHaveLength(3)
    expect(deferred[0]).toEqual({ event: 'orca_relay_edge_leave_deferred', reason: 'host_live' })
  })

  it('moves the excluded host off at the first ask after its desktop disconnects: export, place, fence', async () => {
    const flags: EdgeControlFlags = { mode: 'on', rolloutPermille: 1000 }
    const h = await excludable(flags)
    await h.insertDevice(device('phone-a'))
    await h.assign()
    h.fake.devices = [device('phone-a'), device('phone-b')]
    h.fake.connected = true
    flags.regionExcludeCountries = { 'us-central1': ['CN'] }
    expect(await (await h.assign('us-central1', CHINA)).json()).toMatchObject({ cellUrl: EDGE_URL })
    // The desktop's control is gone (closed, or closed for silence by the export itself).
    h.fake.connected = false
    const response = await h.assign('us-central1', CHINA)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test', assignmentEpoch: 9 })
    expect((await h.postgresDevices()).map((d) => d.id)).toEqual(['phone-a', 'phone-b'])
    expect(h.fake.assignment).toMatchObject({ cellId: 'us-c1', assignmentEpoch: 9 })
  })

  it('treats a rollout decrease the same as an exclusion', async () => {
    const flags: EdgeControlFlags = { mode: 'on', rolloutPermille: 1000, leaveCeilingPermille: 1000 }
    const h = await excludable(flags)
    await h.assign()
    h.fake.connected = true
    flags.rolloutPermille = 0
    const response = await h.assign()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
    h.fake.connected = false
    expect(await (await h.assign()).json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test' })
  })

  it('keeps the 503 with mode off (the evacuation sweep drains the host) and for an operator-denied host', async () => {
    const flags: EdgeControlFlags = { mode: 'on', rolloutPermille: 1000 }
    const h = await excludable(flags)
    await h.assign()
    h.fake.connected = true
    flags.mode = 'off'
    const off = await h.assign()
    expect(off.status).toBe(503)
    expect(off.headers.get('retry-after')).toBe('2')
    flags.mode = 'on'
    h.leaveCohort()
    expect((await h.assign()).status).toBe(503)
    expect(h.assignments.assign).not.toHaveBeenCalled()
  })

  it('keeps the 503 while a front-door switch is pending (the edge may hold an epoch above the row)', async () => {
    const flags: EdgeControlFlags = { mode: 'on', rolloutPermille: 1000 }
    const h = await excludable(flags)
    await h.assign()
    await h.database.query(
      `UPDATE relay_edge_host_regions SET pending_epoch = 2, pending_cell_url = ? WHERE relay_host_id = ?`,
      ['https://cn.relay.example.test', HOST]
    )
    h.fake.connected = true
    flags.regionExcludeCountries = { 'us-central1': ['CN'] }
    expect((await h.assign('us-central1', CHINA)).status).toBe(503)
  })
})

describe('relay edge: production flags with a trusted load balancer address (ORCA_RELAY_IP_COUNTRY_TRUSTED_PROXY_ADDRESSES)', () => {
  const DOOR = 'https://cn.relay.example.test'
  const BALANCER = '198.51.100.250'
  const CHINA = '192.0.2.200'
  const FORGED_US = '198.51.100.7'
  const ipCountry = parseIpCountryTable('192.0.2.0,192.0.2.255,CN\n198.51.100.0,198.51.100.255,US\n')
  // The shape of director/edge.json in production: both regions at 1000, China excluded from both
  // but ramped onto the front door at 1000 (moveOwnControl left out: these asks hold no units).
  const flags = (): EdgeControlFlags => ({
    mode: 'on',
    regionRolloutPermille: { 'us-central1': 1000, 'asia-east2': 1000 },
    regionExcludeCountries: { 'us-central1': ['CN'], 'asia-east2': ['CN'] },
    frontDoor: { url: DOOR, countries: ['CN'] },
    frontDoorCountryRolloutPermille: 1000,
    cohortRegion: 'host'
  })
  async function production(trusted: boolean) {
    const control = flags()
    return await harness('host', {
      allowHosts: new Set(),
      frontDoorUrls: new Set([DOOR]),
      control: () => control,
      ipCountry,
      ...(trusted ? { ipCountryTrustedProxies: new Set([BALANCER]) } : {})
    })
  }
  const tally = (warn: { mock: { calls: unknown[][] } }) =>
    warn.mock.calls
      .map(([line]) => { try { return JSON.parse(String(line)) as Record<string, unknown> } catch { return {} } })
      .filter((event) => event.event === 'orca_relay_edge_region_country')
      .map((event) => event.counts)

  it('through the balancer: a China host is ramped onto the front door, nothing exported', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await production(true)
    const response = await h.assign('us-central1', `${FORGED_US}, ${CHINA}, ${BALANCER}`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 1 })
    expect(h.fake.pushes[0]).toMatchObject({ cellId: EDGE_CELL_ID, locationHint: 'apac' })
    expect(h.fake.exports).toBe(0)
    h.edge.regionCountries.flush()
    expect(tally(warn)).toEqual([{ 'us-central1': { CN: 1 } }])
    warn.mockRestore()
  })

  it('the direct path (no balancer hop): the last entry is the client, so a China host still gets the door', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await production(true)
    const response = await h.assign('us-central1', `${FORGED_US}, ${CHINA}`)
    expect(await response.json()).toMatchObject({ cellUrl: DOOR })
    h.edge.regionCountries.flush()
    expect(tally(warn)).toEqual([{ 'us-central1': { CN: 1 } }])
    warn.mockRestore()
  })

  it('the direct path with a forged China entry: the US client is not mapped to the door', async () => {
    const h = await production(true)
    const response = await h.assign('us-central1', `${CHINA}, ${FORGED_US}`)
    expect(await response.json()).toMatchObject({ cellUrl: EDGE_URL })
  })

  it('without the setting the balancer is geolocated, as before: the China host gets the edge URL', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = await production(false)
    const response = await h.assign('us-central1', `${CHINA}, ${BALANCER}`)
    expect(await response.json()).toMatchObject({ cellUrl: EDGE_URL })
    h.edge.regionCountries.flush()
    expect(tally(warn)).toEqual([{ 'us-central1': { US: 1 } }])
    warn.mockRestore()
  })

  it('a host on the edge URL stays on it (sticky, no export) when its asks start resolving China', async () => {
    const h = await production(true)
    // Before: geolocated as the balancer would have been (US), so the edge's own URL.
    expect(await (await h.assign('us-central1', `${FORGED_US}`)).json()).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
    // After: China, in the cohort through the ramp; not a reconnect, so no switch and no export.
    const after = await h.assign('us-central1', `${FORGED_US}, ${CHINA}, ${BALANCER}`)
    expect(await after.json()).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
    expect(h.fake.exports).toBe(0)
    expect(h.assignments.assign).not.toHaveBeenCalled()
  })
})

describe('relay edge: staging a front door country by bucket (frontDoor.countryPermille), through a trusted load balancer', () => {
  const DOOR = 'https://cn.relay.example.test'
  const BALANCER = '198.51.100.250'
  const CHINA = '192.0.2.200'
  const US = '198.51.100.7'
  const ipCountry = parseIpCountryTable('192.0.2.0,192.0.2.255,CN\n198.51.100.0,198.51.100.255,US\n')
  const candidates = Array.from({ length: 400 }, (_, index) => `rampcnhost${String(index).padStart(6, '0')}`)
  const low = candidates.find((host) => edgeCohortBucketPermille(host) < 10)!
  const high = candidates.find((host) => edgeCohortBucketPermille(host) >= 10)!
  const listed = candidates.find((host) => edgeCohortBucketPermille(host) >= 10 && host !== high)!
  // The rollout state: China no longer excluded (the director geolocates the client behind the
  // balancer), mapped to the front door by country, staged at 10‰. The ramp key left over from the
  // excluded state gates nothing once China is not excluded.
  const flags = (): EdgeControlFlags => ({
    mode: 'on',
    regionRolloutPermille: { 'us-central1': 1000, 'asia-east2': 1000 },
    frontDoor: { url: DOOR, countries: ['CN'], hosts: [listed], countryPermille: 10 },
    frontDoorCountryRolloutPermille: 1000,
    cohortRegion: 'host'
  })
  async function staged() {
    const control = flags()
    const h = await harness('host', {
      allowHosts: new Set(),
      frontDoorUrls: new Set([DOOR]),
      control: () => control,
      ipCountry,
      ipCountryTrustedProxies: new Set([BALANCER])
    })
    return { ...h, control }
  }
  const viaBalancer = (client: string) => `${client}, ${BALANCER}`

  it('only China hosts under the bucket get the door; other countries and listed hosts are unaffected', async () => {
    expect(edgeCohortBucketPermille(low)).toBeLessThan(10)
    const answers: Record<string, unknown> = {}
    for (const [name, host, client] of [
      ['lowChina', low, CHINA],
      ['highChina', high, CHINA],
      ['lowUs', low, US],
      ['listedUs', listed, US],
      ['listedChina', listed, CHINA]
    ] as const) {
      // A fresh director and edge per ask, so every ask is a first move onto the edge.
      const h = await staged()
      const response = await h.assign('us-central1', viaBalancer(client), { host })
      expect(response.status).toBe(200)
      const body = (await response.json()) as { cellUrl: string }
      answers[name] = { cellUrl: body.cellUrl, locationHint: h.fake.pushes[0]?.locationHint }
      expect(h.fake.exports).toBe(0)
    }
    expect(answers).toEqual({
      lowChina: { cellUrl: DOOR, locationHint: 'apac' },
      highChina: { cellUrl: EDGE_URL, locationHint: 'enam' },
      lowUs: { cellUrl: EDGE_URL, locationHint: 'enam' },
      // Listed by id: the door whatever the bucket and country (apac only when matched by country).
      listedUs: { cellUrl: DOOR, locationHint: 'enam' },
      listedChina: { cellUrl: DOOR, locationHint: 'apac' }
    })
  })

  it('lowering it to 0 moves a door host back to the edge URL at its next reconnect, a paced switch with no export', async () => {
    const h = await staged()
    const ask = (reconnect: boolean) => h.assign('us-central1', viaBalancer(CHINA), { host: low, reconnect })
    expect(await (await ask(false)).json()).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 1 })
    h.control.frontDoor = { ...h.control.frontDoor!, countryPermille: 0 }
    // Still in the cohort, so no leave; not a reconnect, so sticky on the door.
    expect(await (await ask(false)).json()).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 1 })
    // The drain-path reconnect switches origin at a newer epoch, pushed without devices.
    expect(await (await ask(true)).json()).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 2 })
    expect(h.fake.pushes).toHaveLength(2)
    expect(h.fake.pushes[1]).toMatchObject({ cellId: EDGE_CELL_ID, assignmentEpoch: 2 })
    expect('devices' in h.fake.pushes[1]!).toBe(false)
    expect(h.fake.exports).toBe(0)
    expect(h.assignments.assign).not.toHaveBeenCalled()
    expect(
      (await h.database.query(`SELECT cell_id, assignment_epoch FROM relay_assignments WHERE relay_host_id = ?`, [low]))[0]
    ).toMatchObject({ cell_id: EDGE_CELL_ID, assignment_epoch: 2 })
    // Raising it again is the same switch the other way.
    h.control.frontDoor = { ...h.control.frontDoor!, countryPermille: 10 }
    expect(await (await ask(true)).json()).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 3 })
    expect(h.fake.exports).toBe(0)
  })

  describe('frontDoor.countryPermilles', () => {
    const KOREA = '203.0.113.9'
    async function perCountry(countryPermilles: Record<string, number>) {
      const control: EdgeControlFlags = {
        ...flags(),
        frontDoor: { url: DOOR, countries: ['CN', 'KR'], countryPermille: 1000, countryPermilles }
      }
      const h = await harness('host', {
        allowHosts: new Set(),
        frontDoorUrls: new Set([DOOR]),
        control: () => control,
        ipCountry: parseIpCountryTable('192.0.2.0,192.0.2.255,CN\n203.0.113.0,203.0.113.255,KR\n'),
        ipCountryTrustedProxies: new Set([BALANCER])
      })
      const ask = (host: string, client: string, reconnect = false) =>
        h.assign('us-central1', viaBalancer(client), { host, reconnect }).then(async (response) => await response.json())
      return { ...h, control, ask }
    }

    it('stages a new country at 0 while China stays at its full rollout; first placement follows the stage', async () => {
      const off = await perCountry({ KR: 0 })
      // China at 1000 maps a high bucket (apac); Korea at 0 maps not even the lowest one (enam).
      expect(await off.ask(high, CHINA)).toMatchObject({ cellUrl: DOOR })
      expect(await off.ask(low, KOREA)).toMatchObject({ cellUrl: EDGE_URL })
      expect(off.fake.pushes.map((push) => push.locationHint)).toEqual(['apac', 'enam'])
      const on = await perCountry({ KR: 10 })
      expect(await on.ask(low, KOREA)).toMatchObject({ cellUrl: DOOR })
      expect(on.fake.pushes.map((push) => push.locationHint)).toEqual(['apac'])
      expect(off.fake.exports + on.fake.exports).toBe(0)
    })

    it('raising or lowering one entry switches a host at its next reconnect, with no export', async () => {
      const h = await perCountry({ KR: 0 })
      expect(await h.ask(low, KOREA)).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 1 })
      h.control.frontDoor = { ...h.control.frontDoor!, countryPermilles: { KR: 10 } }
      expect(await h.ask(low, KOREA, true)).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 2 })
      // KR 10 -> 0: sticky on the door until the next reconnect, then the edge URL.
      h.control.frontDoor = { ...h.control.frontDoor!, countryPermilles: { KR: 0 } }
      expect(await h.ask(low, KOREA)).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 2 })
      expect(await h.ask(low, KOREA, true)).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 3 })
      expect(h.fake.exports).toBe(0)
      expect(h.assignments.assign).not.toHaveBeenCalled()
    })
  })

  it('lowering it to 0 leaves a host listed by id on the door, even on a reconnect', async () => {
    const h = await staged()
    const ask = (reconnect: boolean) => h.assign('us-central1', viaBalancer(CHINA), { host: listed, reconnect })
    expect(await (await ask(false)).json()).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 1 })
    h.control.frontDoor = { ...h.control.frontDoor!, countryPermille: 0 }
    expect(await (await ask(true)).json()).toMatchObject({ cellUrl: DOOR, assignmentEpoch: 1 })
    expect(h.fake.pushes).toHaveLength(1)
    expect(h.fake.exports).toBe(0)
  })
})
