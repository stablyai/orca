import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RelayAssignmentStore } from './assignment/assignment-store.js'
import type { RelayCellConfig, RelayConfig } from './config.js'
import { openInMemoryRelayDatabase, type RelayDatabase } from './database.js'
import type { EdgeAdmin, EdgeAssignBody } from './edge-admin-client.js'
import type { EdgeControlFlags } from './edge-relay-control.js'
import {
  EDGE_CELL_ID,
  EdgeAssignments,
  EdgeMoveBusyError,
  EdgeMoveDeferredError,
  edgeCohortBucketPermille,
  type EdgeRelayConfig
} from './edge-relay.js'
import { RegionlessDrainCohortCounters } from './edge-sticky-verify-counters.js'

const fakes = vi.hoisted(() => ({
  verifyRelayToken: vi.fn(async (token: string) => ({ sub: 'user-1', relayHostId: token }))
}))

vi.mock('./relay-token-verifier.js', () => ({
  createRelayTokenVerifier: () => fakes.verifyRelayToken,
  readBearer: (value: string | undefined) => value?.replace(/^Bearer /, '') ?? null
}))

import { createRelayApp } from './app.js'

// ORCA_RELAY_EDGE_REGIONLESS_DRAIN_COHORT: when a GCE cell drains, most of its hosts re-ask without a
// region (a failed region probe, or the retry after a 400). Under cohortRegion 'host' those were
// judged 'none' and re-placed on another GCE cell; with the flag, a host whose row is on a draining
// cell (isolated for a roll right now, or its own feed says draining) is judged by its recorded
// region and may move onto the edge.

const EDGE_URL = 'https://edge.relay.example.test'
const GCE_CELL: RelayCellConfig = {
  id: 'production-gce-a1',
  url: 'https://a1.relay.example.test',
  capacityRequests: 1_000,
  region: 'asia-east2'
}
const OTHER_URL = 'https://a2.relay.example.test'
const INCARNATION = '11111111-1111-4111-8111-111111111111'
const ROLL_STAMP_MAX_AGE_MS = 2 * 60 * 60_000

const hosts = Array.from({ length: 400 }, (_, index) => `regionlessdr${String(index).padStart(4, '0')}`)
// Under asia-east2's 500: in its cohort.
const lowHost = hosts.find((host) => edgeCohortBucketPermille(host) < 500)!
// In [500, 1000): in us-central1's cohort (what a regionless ask counted as under 'ask'), not asia-east2's.
const splitHost = hosts.find((host) => edgeCohortBucketPermille(host) >= 500)!

const ASIA = { 'us-central1': 1000, 'asia-east2': 500 } as const
const drainFlags = (): EdgeControlFlags => ({
  mode: 'on',
  regionRolloutPermille: { ...ASIA },
  cohortRegion: 'host',
  moveOwnControl: 'drain'
})
// What shipped desktops send: the drain rebind is a reconnect; the retry after a refused region and
// a probe-less ask name nothing and are not reconnects.
const rebind = { reconnect: true }
const retry = {}

const databases: RelayDatabase[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const database of databases.splice(0)) { await database.close() }
})

function relayConfig(): RelayConfig {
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

type CellState = 'roll-isolated' | 'stale-stamp' | 'parked-migration-only' | 'existing-only' | 'general'

// A director with a phase 2 edge and a real assignment store (rows, leases, cell admission). The
// lanes after the edge are faked: anything not moved is answered OTHER_URL.
async function director(
  options: {
    flag?: boolean
    flags?: EdgeControlFlags
    config?: Partial<EdgeRelayConfig>
    cellDraining?: () => boolean
  } = {}
) {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // Asks minutes apart, as a desktop's are: never the director's per-host rate limit.
  vi.useFakeTimers({ toFake: ['Date'] })
  const database = await openInMemoryRelayDatabase()
  databases.push(database)
  const store = new RelayAssignmentStore(database, Date.now, {
    cellDraining: () => options.cellDraining?.() === true
  })
  await store.reconcileCells([GCE_CELL], true)
  await store.recordCellHeartbeat({
    cellId: GCE_CELL.id,
    cellUrl: GCE_CELL.url,
    cellIncarnation: INCARNATION,
    startedAt: Date.now() - 1_000,
    ready: true,
    observedRequests: 0,
    region: 'asia-east2'
  })
  const pushes: string[] = []
  const admin = {
    assign: vi.fn(async (body: EdgeAssignBody) => {
      pushes.push(body.relayHostId)
      return { outcome: 'applied' as const, assignmentEpoch: body.assignmentEpoch }
    }),
    exportHost: vi.fn(async () => ({ outcome: 'exported' as const, assignment: null, devices: [] }))
  } as unknown as EdgeAdmin
  const flags = options.flags ?? drainFlags()
  const edge = new EdgeAssignments(
    database,
    {
      cellUrl: EDGE_URL,
      rolloutPercent: 0,
      allowHosts: new Set(),
      denyHosts: new Set(),
      regions: new Set(['us-central1']),
      control: () => flags,
      ...(options.flag === false ? {} : { regionlessDrainCohort: true }),
      ...options.config
    },
    Date.now,
    admin
  )
  await edge.ensureEdgeCell()
  const assignments = {
    assign: vi.fn(async (identity: { userId: string; relayHostId: string }) => ({
      ...identity,
      cellId: 'production-gce-a2',
      cellUrl: OTHER_URL,
      region: 'asia-east2' as const,
      assignmentEpoch: 50,
      leaseExpiresAt: Date.now() + 90_000
    })),
    resolve: vi.fn(async () => null),
    exchangeRegionCorrection: vi.fn(async () => undefined),
    edgeDrainCellRule: () => store.edgeDrainCellRule()
  }
  const app = createRelayApp(relayConfig(), {
    store: { resolveResume: vi.fn(async () => ({ userId: 'user-1' })) } as never,
    assignments: assignments as never,
    reservePlacement: { plan: vi.fn(async () => ({ kind: 'database' })), raiseEpochFloor: vi.fn(), rowEpochFloor: () => 0 } as never,
    edgeAssignments: edge,
    drain: vi.fn(),
    ready: vi.fn(async () => true)
  })
  const ask = async (relayHostId: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => {
    vi.setSystemTime(Date.now() + 60_000)
    return await app.request('/v1/assign', {
      method: 'POST',
      headers: { authorization: `Bearer ${relayHostId}`, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ v: 1, relayHostId, ...body })
    })
  }
  const assign = async (relayHostId: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => {
    const response = await ask(relayHostId, body, headers)
    expect(response.status).toBe(200)
    return ((await response.json()) as { cellUrl: string }).cellUrl
  }
  const identityOf = (relayHostId: string) => ({ userId: 'user-1', relayHostId })
  // The host placed on the GCE cell with its control up there (one control unit and its lease),
  // having last asked for `preferred`.
  const connected = async (relayHostId: string, preferred: RelayRegion | undefined = 'asia-east2') => {
    const placed = await store.assign(identityOf(relayHostId))
    expect(placed.cellId).toBe(GCE_CELL.id)
    await store.activateControl(identityOf(relayHostId), {
      cellId: GCE_CELL.id,
      assignmentEpoch: placed.assignmentEpoch,
      generation: 1,
      cellIncarnation: INCARNATION
    })
    await database.query(`DELETE FROM relay_assignment_region_preferences WHERE relay_host_id = ?`, [relayHostId])
    if (preferred) {
      await database.query(
        `INSERT INTO relay_assignment_region_preferences (user_id, relay_host_id, preferred_region, observed_at)
         VALUES ('user-1', ?, ?, 0)`,
        [relayHostId, preferred]
      )
    }
    return placed
  }
  const setCell = async (state: CellState) => {
    const admission = state === 'general' ? 'general' : state === 'existing-only' ? 'existing-only' : 'migration-only'
    const stamp =
      state === 'roll-isolated' ? Date.now() : state === 'stale-stamp' ? Date.now() - ROLL_STAMP_MAX_AGE_MS - 60_000 : null
    await database.query(`UPDATE relay_cell_admission SET admission_state = ?, roll_isolated_at = ? WHERE cell_id = ?`, [
      admission,
      stamp,
      GCE_CELL.id
    ])
  }
  const row = async (relayHostId: string) =>
    (
      await database.query(
        `SELECT cell_id, reserved_controls FROM relay_assignments WHERE user_id = 'user-1' AND relay_host_id = ?`,
        [relayHostId]
      )
    )[0]
  const leases = async (relayHostId: string) =>
    await database.query(`SELECT activity_id FROM relay_assignment_activity_leases WHERE relay_host_id = ?`, [relayHostId])
  const recorded = async (relayHostId: string) =>
    (
      await database.query(`SELECT region FROM relay_edge_host_regions WHERE user_id = 'user-1' AND relay_host_id = ?`, [
        relayHostId
      ])
    )[0]?.region
  const counted = vi.spyOn(edge.drainCohortCounters, 'record')
  const outcomes = () => counted.mock.calls.map(([outcome]) => outcome)
  const judge = vi.spyOn(edge, 'judgeCohort')
  const lastJudgement = async () => await judge.mock.results.at(-1)!.value
  return {
    database,
    store,
    edge,
    flags,
    pushes,
    ask,
    assign,
    connected,
    setCell,
    row,
    leases,
    recorded,
    outcomes,
    judge,
    lastJudgement
  }
}

describe('regionless asks from a draining cell (regionlessDrainCohort)', () => {
  it('flag off: a regionless ask from a roll-isolated cell is judged none and answered as before', async () => {
    const d = await director({ flag: false })
    await d.connected(lowHost)
    await d.setCell('roll-isolated')
    for (const body of [rebind, retry]) { expect(await d.assign(lowHost, body)).toBe(OTHER_URL) }
    expect(await d.lastJudgement()).toEqual({ by: 'none' })
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual([])
    expect(await d.row(lowHost)).toMatchObject({ cell_id: GCE_CELL.id })
  })

  it('flag on: the drain rebind (reconnect, held control, moveOwnControl drain) moves the host by its recorded region', async () => {
    const d = await director()
    await d.connected(lowHost)
    await d.setCell('roll-isolated')
    expect(await d.assign(lowHost, rebind)).toBe(EDGE_URL)
    expect(await d.lastJudgement()).toEqual({ by: 'drain', region: 'asia-east2', cellId: GCE_CELL.id })
    // A real move (not keep-only): pushed, the own control taken off the old cell, the region recorded.
    expect(d.pushes).toEqual([lowHost])
    expect(await d.row(lowHost)).toMatchObject({ cell_id: EDGE_CELL_ID })
    expect(Number((await d.row(lowHost))!.reserved_controls)).toBe(0)
    expect(await d.leases(lowHost)).toEqual([])
    expect(await d.recorded(lowHost)).toBe('asia-east2')
    expect(d.outcomes()).toEqual(['judged', 'moved'])
    // Later regionless asks keep it there by the record, with no second push.
    expect(await d.assign(lowHost, retry)).toBe(EDGE_URL)
    expect(await d.lastJudgement()).toEqual({ by: 'record', region: 'asia-east2' })
    expect(d.pushes).toEqual([lowHost])
  })

  it("flag on: with no asked-for region, the cell's region (as a dormant edge move judges it)", async () => {
    const d = await director()
    await d.connected(lowHost, undefined)
    await d.setCell('roll-isolated')
    expect(await d.assign(lowHost, rebind)).toBe(EDGE_URL)
    expect(await d.recorded(lowHost)).toBe('asia-east2')
  })

  it("flag on: a cell whose own feed says draining counts, even while still general", async () => {
    let draining = false
    const d = await director({ cellDraining: () => draining })
    await d.connected(lowHost)
    draining = true
    expect(await d.assign(lowHost, rebind)).toBe(EDGE_URL)
    expect(d.outcomes()).toEqual(['judged', 'moved'])
  })

  it('flag on: held units on an ask that may not take them defer (deferred_units_held), answered as before', async () => {
    const d = await director()
    await d.connected(lowHost)
    await d.setCell('roll-isolated')
    expect(await d.assign(lowHost, retry)).toBe(OTHER_URL)
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual(['judged', 'deferred_units_held'])
    expect(await d.leases(lowHost)).toHaveLength(1)
  })

  it('flag on: parked migration-only, existing-only, a stale roll stamp and general cells keep their hosts pinned', async () => {
    for (const state of ['parked-migration-only', 'existing-only', 'stale-stamp', 'general'] as const) {
      const d = await director()
      await d.connected(lowHost)
      await d.setCell(state)
      for (const body of [rebind, retry]) { expect(await d.assign(lowHost, body)).toBe(OTHER_URL) }
      expect(await d.lastJudgement()).toEqual({ by: 'none' })
      expect(d.pushes).toEqual([])
      expect(d.outcomes()).toEqual([])
      expect(await d.row(lowHost)).toMatchObject({ cell_id: GCE_CELL.id })
    }
  })

  it('flag on: an open migration holds a host whose row has no units left (re-checked under the lock)', async () => {
    const d = await director()
    const placed = await d.connected(lowHost)
    await d.setCell('roll-isolated')
    // The counters drained, the migration row still open.
    await d.database.query(
      `UPDATE relay_assignments SET reserved_controls = 0 WHERE user_id = 'user-1' AND relay_host_id = ?`,
      [lowHost]
    )
    await d.database.query(`DELETE FROM relay_assignment_activity_leases WHERE relay_host_id = ?`, [lowHost])
    await d.database.query(
      `INSERT INTO relay_assignment_migrations
       (user_id, relay_host_id, source_cell_id, target_cell_id, previous_epoch, assignment_epoch,
        source_request_units, target_reserved_units, expires_at, created_at, updated_at)
       VALUES ('user-1', ?, ?, 'production-gce-a2', ?, ?, 0, 0, ?, 0, 0)`,
      [lowHost, GCE_CELL.id, placed.assignmentEpoch, placed.assignmentEpoch + 1, Date.now() + 3_600_000]
    )
    expect(await d.assign(lowHost, rebind)).toBe(OTHER_URL)
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual(['judged', 'deferred_units_held'])
    expect(await d.row(lowHost)).toMatchObject({ cell_id: GCE_CELL.id })
  })

  it('flag on: a cell admitting again between the judgement and the row lock is not moved off (deferred_not_draining)', async () => {
    const d = await director()
    await d.connected(lowHost)
    await d.setCell('roll-isolated')
    const judge = d.judge.getMockImplementation()
    d.judge.mockImplementation(async (...args) => {
      const judged = await (judge ?? EdgeAssignments.prototype.judgeCohort).apply(d.edge, args)
      await d.setCell('general')
      return judged
    })
    expect(await d.assign(lowHost, rebind)).toBe(OTHER_URL)
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual(['judged', 'deferred_not_draining'])
  })

  it('flag on: a host a concurrent ask moved onto the edge after the judgement is answered there, never re-placed', async () => {
    const d = await director()
    await d.connected(lowHost)
    await d.setCell('roll-isolated')
    d.judge.mockImplementation(async (...args) => {
      const judged = await EdgeAssignments.prototype.judgeCohort.apply(d.edge, args)
      // Another director's drain rebind wins the row first.
      await EdgeAssignments.prototype.moveToEdge.call(d.edge, { userId: 'user-1', relayHostId: lowHost }, 0, 'asia-east2', undefined, {
        ownControl: true
      })
      return judged
    })
    expect(await d.assign(lowHost, rebind)).toBe(EDGE_URL)
    expect(await d.row(lowHost)).toMatchObject({ cell_id: EDGE_CELL_ID })
    // One push (the concurrent move's); this ask kept the row as it found it.
    expect(d.pushes).toEqual([lowHost])
    expect(d.outcomes()).toEqual(['judged', 'moved'])
  })

  it('flag on: push failures and a full edge call budget defer, a busy row answers 503, each counted', async () => {
    for (const [error, outcome, status] of [
      [new EdgeMoveDeferredError('push_failed'), 'deferred_push_failed', 200],
      [new EdgeMoveDeferredError('edge_busy'), 'deferred_edge_busy', 200],
      [new EdgeMoveBusyError(), 'busy', 503]
    ] as const) {
      const d = await director()
      await d.connected(lowHost)
      await d.setCell('roll-isolated')
      vi.spyOn(d.edge, 'moveToEdge').mockRejectedValueOnce(error)
      const response = await d.ask(lowHost, rebind)
      expect(response.status).toBe(status)
      expect(d.outcomes()).toEqual(['judged', outcome])
    }
  })

  it('flag on: the deny list still wins, with no drain judgement', async () => {
    const d = await director({ config: { denyHosts: new Set([lowHost]) } })
    await d.connected(lowHost)
    await d.setCell('roll-isolated')
    for (const body of [rebind, retry, { preferredRegion: 'asia-east2', reconnect: true }]) {
      expect(await d.assign(lowHost, body)).toBe(OTHER_URL)
    }
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual([])
  })

  it('flag on: a host its recorded region does not take is not moved, and nothing else differs', async () => {
    const d = await director()
    await d.connected(splitHost)
    await d.setCell('roll-isolated')
    const leave = vi.spyOn(d.edge, 'leaveEdge')
    for (const body of [rebind, retry]) { expect(await d.assign(splitHost, body)).toBe(OTHER_URL) }
    expect(d.outcomes()).toEqual(['judged', 'not_in_cohort', 'judged', 'not_in_cohort'])
    expect(leave).not.toHaveBeenCalled()
    expect(d.pushes).toEqual([])
    // Region rollout at 0, or mode off: not moved either.
    for (const flags of [
      { ...drainFlags(), regionRolloutPermille: { ...ASIA, 'asia-east2': 0 } },
      { ...drainFlags(), mode: 'off' as const }
    ]) {
      const o = await director({ flags })
      await o.connected(lowHost)
      await o.setCell('roll-isolated')
      expect(await o.assign(lowHost, rebind)).toBe(OTHER_URL)
      expect(o.pushes).toEqual([])
    }
  })

  it('flag on: a country its recorded region excludes is not moved (front-door rules apply)', async () => {
    let country = 'CN'
    const d = await director({
      flags: { ...drainFlags(), regionExcludeCountries: { 'asia-east2': ['CN'] } },
      config: { ipCountry: { country: () => country } }
    })
    await d.connected(lowHost)
    await d.setCell('roll-isolated')
    const forwarded = { 'x-forwarded-for': '203.0.113.7' }
    expect(await d.assign(lowHost, rebind, forwarded)).toBe(OTHER_URL)
    expect(d.pushes).toEqual([])
    country = 'HK'
    expect(await d.assign(lowHost, rebind, forwarded)).toBe(EDGE_URL)
    expect(d.pushes).toEqual([lowHost])
  })

  it('flag on: a named-region ask is judged by the ask', async () => {
    const d = await director()
    await d.connected(splitHost, 'us-central1')
    await d.setCell('roll-isolated')
    // Named asia-east2: out of its cohort, so not moved, though its record says us-central1.
    expect(await d.assign(splitHost, { preferredRegion: 'asia-east2', reconnect: true })).toBe(OTHER_URL)
    expect(await d.lastJudgement()).toEqual({ by: 'ask', region: 'asia-east2' })
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual([])
  })

  it("flag on: without cohortRegion 'host' nothing changes (regionless asks are judged by the ask)", async () => {
    const d = await director({ flags: { mode: 'on', regionRolloutPermille: { ...ASIA }, moveOwnControl: 'drain' } })
    await d.connected(splitHost)
    await d.setCell('roll-isolated')
    // As before: a regionless ask counts as us-central1, whose cohort takes it.
    expect(await d.assign(splitHost, rebind)).toBe(EDGE_URL)
    expect(await d.lastJudgement()).toEqual({ by: 'ask', region: undefined })
    expect(d.outcomes()).toEqual([])
  })

  it('flag on: the judgement costs the one read it always made', async () => {
    const d = await director()
    await d.connected(lowHost)
    await d.setCell('general')
    const query = vi.spyOn(d.database, 'query')
    expect(await d.edge.judgeCohort({ userId: 'user-1', relayHostId: lowHost }, undefined, d.store.edgeDrainCellRule())).toEqual({
      by: 'none'
    })
    expect(query).toHaveBeenCalledTimes(1)
  })
})

describe('regionless drain cohort counters', () => {
  it('log one aggregate line per minute, with no host or account ids', () => {
    let now = 0
    const lines: string[] = []
    const counters = new RegionlessDrainCohortCounters(() => now, (line) => lines.push(line))
    counters.record('judged')
    counters.record('moved')
    counters.record('judged')
    counters.record('deferred_edge_busy')
    expect(lines).toEqual([])
    now = 60_000
    counters.record('judged')
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        event: 'orca_relay_edge_regionless_drain_cohort',
        judged: 2,
        moved: 1,
        not_in_cohort: 0,
        deferred_units_held: 0,
        deferred_push_failed: 0,
        deferred_edge_busy: 1,
        deferred_not_draining: 0,
        busy: 0
      }
    ])
  })

  it('flush a quiet minute on the timer, and log nothing for a minute with no records', () => {
    vi.useFakeTimers()
    const lines: string[] = []
    const counters = new RegionlessDrainCohortCounters(() => Date.now(), (line) => lines.push(line))
    counters.start()
    counters.record('judged')
    counters.record('not_in_cohort')
    vi.advanceTimersByTime(30_000)
    expect(lines).toEqual([])
    vi.advanceTimersByTime(60_000)
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([{ judged: 1, not_in_cohort: 1 }])
    vi.advanceTimersByTime(10 * 60_000)
    expect(lines).toHaveLength(1)
    counters.record('judged')
    vi.advanceTimersByTime(2 * 60_000)
    expect(lines).toHaveLength(2)
    counters.stop()
  })
})
