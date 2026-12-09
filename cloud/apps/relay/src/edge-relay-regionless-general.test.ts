import type { RelayRegion } from '@orca-cloud/relay-contract/relay-regions'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RelayAssignmentStore } from './assignment/assignment-store.js'
import type { RelayCellConfig, RelayConfig } from './config.js'
import { openInMemoryRelayDatabase, type RelayDatabase } from './database.js'
import type { EdgeAdmin, EdgeAssignBody } from './edge-admin-client.js'
import { parseEdgeControlOver, type EdgeControlFlags } from './edge-relay-control.js'
import {
  EDGE_CELL_ID,
  EdgeAssignments,
  EdgeMoveBusyError,
  EdgeMoveDeferredError,
  edgeCohortBucketPermille,
  edgeLockedCallsMax,
  type EdgeRelayConfig
} from './edge-relay.js'
import { RegionlessGeneralCohortCounters } from './edge-sticky-verify-counters.js'

const fakes = vi.hoisted(() => ({
  verifyRelayToken: vi.fn(async (token: string) => ({ sub: 'user-1', relayHostId: token }))
}))

vi.mock('./relay-token-verifier.js', () => ({
  createRelayTokenVerifier: () => fakes.verifyRelayToken,
  readBearer: (value: string | undefined) => value?.replace(/^Bearer /, '') ?? null
}))

import { createRelayApp } from './app.js'

// ORCA_RELAY_EDGE_REGIONLESS_GENERAL_COHORT: the last general GCE cells never empty while about half
// of all asks name no region. Under cohortRegion 'host' such an ask of a host with no row, or whose
// row is on a general (admitting, not draining) cell, was judged 'none' and placed on GCE. With the
// flag it is judged by a region ('general') and may move onto the edge under the same gates as a
// 'drain' judgement.

const EDGE_URL = 'https://edge.relay.example.test'
const DOOR_URL = 'https://door.relay.example.test'
const GCE_CELL: RelayCellConfig = {
  id: 'production-gce-g1',
  url: 'https://g1.relay.example.test',
  capacityRequests: 1_000,
  region: 'asia-east2'
}
const OTHER_URL = 'https://g2.relay.example.test'
const INCARNATION = '22222222-2222-4222-8222-222222222222'

const hosts = Array.from({ length: 400 }, (_, index) => `regionlessgn${String(index).padStart(4, '0')}`)
// Bucket under 500, and one in [500, 1000).
const lowHost = hosts.find((host) => edgeCohortBucketPermille(host) < 500)!
const splitHost = hosts.find((host) => edgeCohortBucketPermille(host) >= 500)!
const otherLowHost = hosts.filter((host) => edgeCohortBucketPermille(host) < 500)[1]!

// Production today: both regions at 1000‰.
const FULL = { 'us-central1': 1000, 'asia-east2': 1000 } as const
// The operator's map; DE deliberately unmapped.
const COUNTRY_REGIONS = { US: 'us-central1', JP: 'asia-east2', HK: 'asia-east2', CN: 'asia-east2' } as const
const generalFlags = (extra: Partial<EdgeControlFlags> = {}): EdgeControlFlags => ({
  mode: 'on',
  regionRolloutPermille: { ...FULL },
  cohortRegion: 'host',
  moveOwnControl: 'drain',
  regionlessGeneralCountryRegions: { ...COUNTRY_REGIONS },
  regionlessGeneralPermille: 1000,
  ...extra
})
const rebind = { reconnect: true }
const retry = {}
const forwarded = { 'x-forwarded-for': '203.0.113.7' }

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

// SQLite serializes transactions; run them inline so moves overlap as they do on Postgres.
function overlapping(database: RelayDatabase): RelayDatabase {
  return new Proxy(database, {
    get(target, property) {
      if (property === 'transaction') {
        return async <T>(operation: (transaction: RelayDatabase) => Promise<T>) => await operation(target)
      }
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

type CellState = 'general' | 'roll-isolated' | 'parked-migration-only' | 'existing-only' | 'reserve-mode'

// A director with a phase 2 edge and a real assignment store. The lanes after the edge are faked:
// anything not moved is answered OTHER_URL.
async function director(
  options: {
    flag?: boolean
    drainFlag?: boolean
    flags?: EdgeControlFlags
    config?: Partial<EdgeRelayConfig>
    cellDraining?: () => boolean
    // Overlapping transactions and the 3-connection pool's push cap (edgeLockedCallsMax(3) = 1).
    capped?: boolean
  } = {}
) {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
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
  await database.query(`UPDATE relay_cell_admission SET admission_state = 'general', roll_isolated_at = NULL WHERE cell_id = ?`, [
    GCE_CELL.id
  ])
  const pushes: EdgeAssignBody[] = []
  let hang: Promise<void> | undefined
  let release = () => {}
  const admin = {
    assign: vi.fn(async (body: EdgeAssignBody) => {
      pushes.push(body)
      if (hang) { await hang }
      return { outcome: 'applied' as const, assignmentEpoch: body.assignmentEpoch }
    }),
    exportHost: vi.fn(async () => ({ outcome: 'exported' as const, assignment: null, devices: [] }))
  } as unknown as EdgeAdmin
  const hangPushes = () => {
    hang = new Promise((resolve) => (release = resolve))
  }
  let country: string | undefined = 'US'
  const flags = options.flags ?? generalFlags()
  const edge = new EdgeAssignments(
    options.capped ? overlapping(database) : database,
    {
      cellUrl: EDGE_URL,
      rolloutPercent: 0,
      allowHosts: new Set(),
      denyHosts: new Set(),
      regions: new Set(['us-central1']),
      control: () => flags,
      ipCountry: { country: () => country },
      // The country fix (ORCA_RELAY_IP_COUNTRY_TRUSTED_PROXY_ADDRESSES) is on.
      ipCountryTrustedProxies: new Set(['198.51.100.250']),
      ...(options.flag === false ? {} : { regionlessGeneralCohort: true }),
      ...(options.drainFlag === true ? { regionlessDrainCohort: true } : {}),
      ...options.config
    },
    Date.now,
    admin,
    options.capped ? edgeLockedCallsMax(3) : undefined
  )
  await edge.ensureEdgeCell()
  const assignments = {
    assign: vi.fn(async (identity: { userId: string; relayHostId: string }) => ({
      ...identity,
      cellId: 'production-gce-g2',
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
  const ask = async (relayHostId: string, body: Record<string, unknown>, headers: Record<string, string> = forwarded) => {
    vi.setSystemTime(Date.now() + 60_000)
    return await app.request('/v1/assign', {
      method: 'POST',
      headers: { authorization: `Bearer ${relayHostId}`, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ v: 1, relayHostId, ...body })
    })
  }
  const assign = async (relayHostId: string, body: Record<string, unknown>, headers?: Record<string, string>) => {
    const response = await ask(relayHostId, body, headers)
    expect(response.status).toBe(200)
    return ((await response.json()) as { cellUrl: string }).cellUrl
  }
  const identityOf = (relayHostId: string) => ({ userId: 'user-1', relayHostId })
  // The host placed on the general cell with its control up there, having last asked for `preferred`.
  // null: no recorded preference.
  const connected = async (relayHostId: string, preferred: RelayRegion | null = 'asia-east2') => {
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
    if (state === 'reserve-mode') {
      // Still general by admission; its admit mode is reserve (controls admitted from memory).
      await database.query(
        `INSERT INTO relay_cell_admit_modes (cell_id, admit_mode, updated_at) VALUES (?, 'reserve', ?)
         ON CONFLICT (cell_id) DO UPDATE SET admit_mode = 'reserve'`,
        [GCE_CELL.id, Date.now()]
      )
      return
    }
    const admission = state === 'general' ? 'general' : state === 'existing-only' ? 'existing-only' : 'migration-only'
    const stamp = state === 'roll-isolated' ? Date.now() : null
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
  const counted = vi.spyOn(edge.generalCohortCounters, 'record')
  const outcomes = () => counted.mock.calls.map(([outcome]) => outcome)
  const drainCounted = vi.spyOn(edge.drainCohortCounters, 'record')
  const drainOutcomes = () => drainCounted.mock.calls.map(([outcome]) => outcome)
  const judge = vi.spyOn(edge, 'judgeCohort')
  const lastJudgement = async () => await judge.mock.results.at(-1)!.value
  return {
    database,
    store,
    edge,
    flags,
    assignments,
    pushes,
    pushed: () => pushes.map((body) => body.relayHostId),
    hangPushes,
    release: () => release(),
    setCountry: (value: string | undefined) => {
      country = value
    },
    ask,
    assign,
    identityOf,
    connected,
    setCell,
    row,
    leases,
    recorded,
    outcomes,
    drainOutcomes,
    judge,
    lastJudgement
  }
}

describe('regionless asks of hosts with no row or on a general cell (regionlessGeneralCohort)', () => {
  it('flag off: judged none from the one unchanged read, placed as before, nothing counted (map and permille set)', async () => {
    const d = await director({ flag: false })
    expect(d.flags.regionlessGeneralPermille).toBe(1000)
    await d.connected(lowHost)
    const query = vi.spyOn(d.database, 'query')
    for (const host of [lowHost, otherLowHost]) {
      for (const body of [rebind, retry]) { expect(await d.assign(host, body)).toBe(OTHER_URL) }
      expect(await d.lastJudgement()).toEqual({ by: 'none' })
    }
    // No cell rule handed in, and the judgement's read is the pre-flag query (no admission join).
    for (const call of d.judge.mock.calls) { expect(call[2]).toBeUndefined() }
    const judgementReads = query.mock.calls.filter(([sql]) => sql.includes('LEFT JOIN relay_edge_host_regions r'))
    expect(judgementReads).toHaveLength(4)
    for (const [sql] of judgementReads) {
      expect(sql).not.toContain('relay_cell_admission')
      expect(sql).not.toContain('relay_assignment_region_preferences')
    }
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual([])
    expect(await d.row(lowHost)).toMatchObject({ cell_id: GCE_CELL.id })
  })

  it('flag on: the reconnect of a live host on a general cell moves it by its recorded region (own control taken)', async () => {
    const d = await director()
    await d.connected(lowHost)
    expect(await d.assign(lowHost, rebind)).toBe(EDGE_URL)
    expect(await d.lastJudgement()).toEqual({ by: 'general', region: 'asia-east2', cellId: GCE_CELL.id })
    expect(d.pushed()).toEqual([lowHost])
    expect(d.pushes[0]!.locationHint).toBe('apac')
    expect(await d.row(lowHost)).toMatchObject({ cell_id: EDGE_CELL_ID })
    expect(Number((await d.row(lowHost))!.reserved_controls)).toBe(0)
    expect(await d.leases(lowHost)).toEqual([])
    expect(await d.recorded(lowHost)).toBe('asia-east2')
    expect(d.outcomes()).toEqual(['judged', 'moved'])
    // Later regionless asks keep it there by the record, with no second push.
    expect(await d.assign(lowHost, retry)).toBe(EDGE_URL)
    expect(await d.lastJudgement()).toEqual({ by: 'record', region: 'asia-east2' })
    expect(d.pushed()).toEqual([lowHost])
  })

  it("flag on: with no recorded preference, the map of the ask's country, never the cell's region", async () => {
    const d = await director()
    await d.connected(lowHost, null)
    d.setCountry('US')
    expect(await d.assign(lowHost, rebind)).toBe(EDGE_URL)
    expect(await d.lastJudgement()).toEqual({ by: 'general', region: 'us-central1', cellId: GCE_CELL.id })
    expect(d.pushes.map((body) => body.locationHint)).toEqual(['enam'])
    expect(await d.recorded(lowHost)).toBe('us-central1')
  })

  it('flag on: no recorded preference and an unmapped or unknown country is not judged, placed as before', async () => {
    for (const [country, outcome] of [
      ['DE', 'unmapped_country'],
      [undefined, 'unknown_country']
    ] as const) {
      const d = await director()
      await d.connected(lowHost, null)
      d.setCountry(country)
      for (const body of [rebind, retry]) { expect(await d.assign(lowHost, body)).toBe(OTHER_URL) }
      expect(await d.lastJudgement()).toEqual({ by: 'none' })
      expect(d.pushes).toEqual([])
      expect(d.outcomes()).toEqual([outcome, outcome])
      expect(await d.row(lowHost)).toMatchObject({ cell_id: GCE_CELL.id })
    }
  })

  it('flag on: a recorded preference judges the host whatever the country (even unmapped)', async () => {
    const d = await director()
    await d.connected(lowHost, 'us-central1')
    d.setCountry('DE')
    expect(await d.assign(lowHost, rebind)).toBe(EDGE_URL)
    expect(await d.recorded(lowHost)).toBe('us-central1')
  })

  it('flag on: a live host is not moved on an ask that may not take its control (deferred_units_held), answered as before', async () => {
    const d = await director()
    await d.connected(lowHost)
    expect(await d.assign(lowHost, retry)).toBe(OTHER_URL)
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual(['judged', 'deferred_units_held'])
    expect(await d.leases(lowHost)).toHaveLength(1)
    expect(await d.row(lowHost)).toMatchObject({ cell_id: GCE_CELL.id })
  })

  it('flag on: a dormant host (no units) moves on any regionless ask', async () => {
    const d = await director()
    await d.connected(lowHost)
    // Its control gone: counters and lease released.
    await d.database.query(
      `UPDATE relay_assignments SET reserved_controls = 0 WHERE user_id = 'user-1' AND relay_host_id = ?`,
      [lowHost]
    )
    await d.database.query(`DELETE FROM relay_assignment_activity_leases WHERE relay_host_id = ?`, [lowHost])
    expect(await d.assign(lowHost, retry)).toBe(EDGE_URL)
    expect(d.outcomes()).toEqual(['judged', 'moved'])
  })

  it('flag on: a host with no row is judged by its country (US: us-central1, enam) and inserted on the edge', async () => {
    const d = await director()
    expect(await d.assign(lowHost, retry)).toBe(EDGE_URL)
    expect(await d.lastJudgement()).toEqual({ by: 'general', region: 'us-central1', cellId: null })
    expect(d.pushes.map((body) => body.locationHint)).toEqual(['enam'])
    expect(await d.row(lowHost)).toMatchObject({ cell_id: EDGE_CELL_ID })
    expect(await d.recorded(lowHost)).toBe('us-central1')
    expect(d.outcomes()).toEqual(['judged', 'judged_no_row', 'moved'])
    expect(d.assignments.assign).not.toHaveBeenCalled()
  })

  it('flag on: a host with no row whose country is unknown or unmapped is not judged, placed as before', async () => {
    const d = await director()
    d.setCountry(undefined)
    expect(await d.assign(lowHost, retry)).toBe(OTHER_URL)
    expect(await d.lastJudgement()).toEqual({ by: 'none' })
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual(['unknown_country'])
    // No IP table at all: the same.
    const n = await director({ config: { ipCountry: undefined } })
    expect(await n.assign(lowHost, retry)).toBe(OTHER_URL)
    expect(n.outcomes()).toEqual(['unknown_country'])
    // Known but not in the map: no default region.
    const u = await director()
    u.setCountry('DE')
    expect(await u.assign(lowHost, retry)).toBe(OTHER_URL)
    expect(await u.lastJudgement()).toEqual({ by: 'none' })
    expect(u.outcomes()).toEqual(['unmapped_country'])
    expect(u.assignments.assign).toHaveBeenCalled()
  })

  it('flag on: without the trusted proxy addresses (the country fix) the country is unknown to the map', async () => {
    const d = await director({ config: { ipCountryTrustedProxies: undefined } })
    expect(await d.assign(lowHost, retry)).toBe(OTHER_URL)
    await d.connected(otherLowHost, null)
    expect(await d.assign(otherLowHost, rebind)).toBe(OTHER_URL)
    expect(d.outcomes()).toEqual(['unknown_country', 'unknown_country'])
    expect(d.pushes).toEqual([])
    // A recorded preference needs no country: still judged.
    const p = await director({ config: { ipCountryTrustedProxies: new Set() } })
    await p.connected(lowHost, 'asia-east2')
    expect(await p.assign(lowHost, rebind)).toBe(EDGE_URL)
    expect(p.outcomes()).toEqual(['judged', 'moved'])
  })

  it('flag on: without the map nothing is judged, recorded preference or not, and the read is the pre-flag one', async () => {
    const d = await director({ flags: generalFlags({ regionlessGeneralCountryRegions: undefined }) })
    await d.connected(lowHost)
    const query = vi.spyOn(d.database, 'query')
    for (const host of [lowHost, otherLowHost]) {
      expect(await d.assign(host, rebind)).toBe(OTHER_URL)
      expect(await d.lastJudgement()).toEqual({ by: 'none' })
    }
    for (const [sql] of query.mock.calls.filter(([sql]) => sql.includes('LEFT JOIN relay_edge_host_regions r'))) {
      expect(sql).not.toContain('relay_cell_admission')
    }
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual([])
  })

  it('flag on: regionlessGeneralPermille stages hosts by cohort bucket (absent: nobody)', async () => {
    const bucket = edgeCohortBucketPermille(lowHost)
    for (const [permille, judged] of [
      [undefined, false],
      [0, false],
      [bucket, false],
      [bucket + 1, true]
    ] as const) {
      const d = await director({ flags: generalFlags({ regionlessGeneralPermille: permille }) })
      await d.connected(lowHost)
      expect(await d.assign(lowHost, rebind)).toBe(judged ? EDGE_URL : OTHER_URL)
      expect(d.outcomes()).toEqual(judged ? ['judged', 'moved'] : [])
      // A host with no row likewise.
      expect(await d.assign(otherLowHost, retry)).toBe(
        judged && edgeCohortBucketPermille(otherLowHost) < bucket + 1 ? EDGE_URL : OTHER_URL
      )
    }
  })

  it("flag on: a no-row host from a country asia-east2 excludes is judged there and kept off (the exclusion applies)", async () => {
    const d = await director({ flags: generalFlags({ regionExcludeCountries: { 'asia-east2': ['CN'] } }) })
    d.setCountry('CN')
    const leave = vi.spyOn(d.edge, 'leaveEdge')
    expect(await d.assign(lowHost, retry)).toBe(OTHER_URL)
    expect(await d.lastJudgement()).toEqual({ by: 'general', region: 'asia-east2', cellId: null })
    expect(d.outcomes()).toEqual(['judged', 'judged_no_row', 'not_in_cohort'])
    expect(leave).not.toHaveBeenCalled()
    expect(d.pushes).toEqual([])
  })

  it('flag on: the same exclusion keeps an existing row on the general cell (recorded asia-east2)', async () => {
    const d = await director({ flags: generalFlags({ regionExcludeCountries: { 'asia-east2': ['CN'] } }) })
    await d.connected(lowHost)
    d.setCountry('CN')
    expect(await d.assign(lowHost, rebind)).toBe(OTHER_URL)
    expect(d.outcomes()).toEqual(['judged', 'not_in_cohort'])
    d.setCountry('HK')
    expect(await d.assign(lowHost, rebind)).toBe(EDGE_URL)
  })

  it('flag on: front door staging (frontDoor.countryPermille) routes a no-row host from a front door country as an asia-east2 ask', async () => {
    const flags = generalFlags({ frontDoor: { url: DOOR_URL, countries: ['JP'], countryPermille: 500 } })
    const d = await director({ flags, config: { frontDoorUrls: new Set([DOOR_URL]) } })
    d.setCountry('JP')
    // Under the stage: answered through the front door.
    expect(await d.assign(lowHost, rebind)).toBe(DOOR_URL)
    expect(await d.lastJudgement()).toEqual({ by: 'general', region: 'asia-east2', cellId: null })
    // Above it: still on the edge (the stage never decides the cohort), on the edge's own URL.
    expect(await d.assign(splitHost, rebind)).toBe(EDGE_URL)
    // Both objects placed in apac (judged asia-east2), recorded asia-east2.
    expect(d.pushes.map((body) => body.locationHint)).toEqual(['apac', 'apac'])
    expect(await d.recorded(lowHost)).toBe('asia-east2')
    expect(await d.recorded(splitHost)).toBe('asia-east2')
    expect(d.outcomes()).toEqual(['judged', 'judged_no_row', 'moved', 'judged', 'judged_no_row', 'moved'])
  })

  it('flag on: an excluded country joins only through the front door country ramp, as an asia-east2 ask would', async () => {
    const flags = generalFlags({
      regionExcludeCountries: { 'asia-east2': ['CN'] },
      frontDoor: { url: DOOR_URL, countries: ['CN'] },
      frontDoorCountryRolloutPermille: 500
    })
    const d = await director({ flags, config: { frontDoorUrls: new Set([DOOR_URL]) } })
    d.setCountry('CN')
    expect(await d.assign(lowHost, rebind)).toBe(DOOR_URL)
    expect(await d.assign(splitHost, rebind)).toBe(OTHER_URL)
    expect(d.outcomes()).toEqual(['judged', 'judged_no_row', 'moved', 'judged', 'judged_no_row', 'not_in_cohort'])
  })

  it('flag on: a host its region does not take is not moved, and nothing else differs', async () => {
    const d = await director({ flags: generalFlags({ regionRolloutPermille: { ...FULL, 'asia-east2': 500 } }) })
    await d.connected(splitHost)
    const leave = vi.spyOn(d.edge, 'leaveEdge')
    for (const body of [rebind, retry]) { expect(await d.assign(splitHost, body)).toBe(OTHER_URL) }
    expect(d.outcomes()).toEqual(['judged', 'not_in_cohort', 'judged', 'not_in_cohort'])
    expect(leave).not.toHaveBeenCalled()
    expect(d.pushes).toEqual([])
    const off = await director({ flags: generalFlags({ mode: 'off' }) })
    await off.connected(lowHost)
    expect(await off.assign(lowHost, rebind)).toBe(OTHER_URL)
    expect(await off.assign(otherLowHost, rebind)).toBe(OTHER_URL)
    expect(off.pushes).toEqual([])
  })

  it('flag on: the deny list still wins, with no general judgement', async () => {
    const d = await director({ config: { denyHosts: new Set([lowHost, otherLowHost]) } })
    await d.connected(lowHost)
    for (const body of [rebind, retry, { preferredRegion: 'asia-east2', reconnect: true }]) {
      expect(await d.assign(lowHost, body)).toBe(OTHER_URL)
      expect(await d.assign(otherLowHost, body)).toBe(OTHER_URL)
    }
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual([])
  })

  it('flag on: draining, parked migration-only, existing-only and reserve-mode cells are not general', async () => {
    for (const state of ['roll-isolated', 'parked-migration-only', 'existing-only', 'reserve-mode'] as const) {
      const d = await director()
      await d.connected(lowHost)
      await d.setCell(state)
      for (const body of [rebind, retry]) { expect(await d.assign(lowHost, body)).toBe(OTHER_URL) }
      expect(await d.lastJudgement()).toEqual({ by: 'none' })
      expect(d.pushes).toEqual([])
      expect(d.outcomes()).toEqual([])
    }
    // A general cell whose own feed says draining is not general either.
    let draining = false
    const fed = await director({ cellDraining: () => draining })
    await fed.connected(lowHost)
    draining = true
    expect(await fed.assign(lowHost, rebind)).toBe(OTHER_URL)
    expect(fed.outcomes()).toEqual([])
  })

  it('both flags on: a draining cell is judged drain, a general one general', async () => {
    const d = await director({ drainFlag: true })
    await d.connected(lowHost)
    await d.setCell('roll-isolated')
    expect(await d.assign(lowHost, rebind)).toBe(EDGE_URL)
    expect(d.drainOutcomes()).toEqual(['judged', 'moved'])
    expect(d.outcomes()).toEqual([])
    await d.setCell('general')
    await d.connected(otherLowHost)
    expect(await d.assign(otherLowHost, rebind)).toBe(EDGE_URL)
    expect(d.outcomes()).toEqual(['judged', 'moved'])
  })

  it('flag on: an open migration holds a host whose row has no units left (re-checked under the lock)', async () => {
    const d = await director()
    const placed = await d.connected(lowHost)
    await d.database.query(
      `UPDATE relay_assignments SET reserved_controls = 0 WHERE user_id = 'user-1' AND relay_host_id = ?`,
      [lowHost]
    )
    await d.database.query(`DELETE FROM relay_assignment_activity_leases WHERE relay_host_id = ?`, [lowHost])
    await d.database.query(
      `INSERT INTO relay_assignment_migrations
       (user_id, relay_host_id, source_cell_id, target_cell_id, previous_epoch, assignment_epoch,
        source_request_units, target_reserved_units, expires_at, created_at, updated_at)
       VALUES ('user-1', ?, ?, 'production-gce-g2', ?, ?, 0, 0, ?, 0, 0)`,
      [lowHost, GCE_CELL.id, placed.assignmentEpoch, placed.assignmentEpoch + 1, Date.now() + 3_600_000]
    )
    expect(await d.assign(lowHost, rebind)).toBe(OTHER_URL)
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual(['judged', 'deferred_units_held'])
  })

  it('flag on: a cell that stops being general between the judgement and the row lock is not moved off (deferred_not_general)', async () => {
    for (const state of ['roll-isolated', 'reserve-mode'] as const) {
      const d = await director()
      await d.connected(lowHost)
      d.judge.mockImplementation(async (...args) => {
        const judged = await EdgeAssignments.prototype.judgeCohort.apply(d.edge, args)
        await d.setCell(state)
        return judged
      })
      expect(await d.assign(lowHost, rebind)).toBe(OTHER_URL)
      expect(d.pushes).toEqual([])
      expect(d.outcomes()).toEqual(['judged', 'deferred_not_general'])
      expect(await d.row(lowHost)).toMatchObject({ cell_id: GCE_CELL.id })
    }
  })

  it('flag on: a connected host on a reserve-mode cell (no lease, no counters) is never moved by its hourly refresh', async () => {
    const d = await director()
    await d.connected(lowHost)
    // As a reserve cell admits it: from memory, nothing in Postgres.
    await d.database.query(
      `UPDATE relay_assignments SET reserved_controls = 0 WHERE user_id = 'user-1' AND relay_host_id = ?`,
      [lowHost]
    )
    await d.database.query(`DELETE FROM relay_assignment_activity_leases WHERE relay_host_id = ?`, [lowHost])
    await d.setCell('reserve-mode')
    for (const body of [retry, rebind]) { expect(await d.assign(lowHost, body)).toBe(OTHER_URL) }
    expect(await d.lastJudgement()).toEqual({ by: 'none' })
    expect(d.pushes).toEqual([])
    expect(await d.row(lowHost)).toMatchObject({ cell_id: GCE_CELL.id })
  })

  it('flag on: a host a concurrent ask moved onto the edge after the judgement is answered there, its record kept', async () => {
    for (const [withRow, frontDoor] of [
      [true, false],
      [false, false],
      [true, true],
      [false, true]
    ] as const) {
      const d = await director(
        frontDoor
          ? { flags: generalFlags({ frontDoor: { url: DOOR_URL, countries: ['JP'] } }), config: { frontDoorUrls: new Set([DOOR_URL]) } }
          : {}
      )
      // Judged us-central1 (preference, or the US country with no row); the concurrent move records asia-east2.
      if (withRow) { await d.connected(lowHost, 'us-central1') }
      d.judge.mockImplementation(async (...args) => {
        const judged = await EdgeAssignments.prototype.judgeCohort.apply(d.edge, args)
        await EdgeAssignments.prototype.moveToEdge.call(d.edge, d.identityOf(lowHost), 0, 'asia-east2', undefined, {
          ownControl: true
        })
        return judged
      })
      expect(await d.assign(lowHost, rebind)).toBe(EDGE_URL)
      expect(await d.row(lowHost)).toMatchObject({ cell_id: EDGE_CELL_ID })
      // One push (the concurrent move's); this ask kept the row as it found it.
      expect(d.pushed()).toEqual([lowHost])
      expect(d.assignments.assign).not.toHaveBeenCalled()
      expect((await d.lastJudgement()).region).toBe('us-central1')
      expect(await d.recorded(lowHost)).toBe('asia-east2')
      expect(d.outcomes()).toEqual(withRow ? ['judged', 'moved'] : ['judged', 'judged_no_row', 'moved'])
    }
  })

  it('flag on: a no-row host a concurrent ask placed on GCE meanwhile defers (deferred_not_general), never 503', async () => {
    // Placed before the row lock.
    const d = await director()
    d.judge.mockImplementation(async (...args) => {
      const judged = await EdgeAssignments.prototype.judgeCohort.apply(d.edge, args)
      await d.store.assign(d.identityOf(lowHost))
      return judged
    })
    expect(await d.assign(lowHost, retry)).toBe(OTHER_URL)
    expect(d.pushes).toEqual([])
    expect(d.outcomes()).toEqual(['judged', 'judged_no_row', 'deferred_not_general'])
    expect(await d.row(lowHost)).toMatchObject({ cell_id: GCE_CELL.id })

    // Placed between the row lock (no row: nothing locked) and the edge insert, which then conflicts.
    const r = await director()
    const transaction = r.database.transaction.bind(r.database)
    let raced = false
    vi.spyOn(r.database, 'transaction').mockImplementation(async (operation) =>
      await transaction(async (tx) =>
        await operation(
          new Proxy(tx, {
            get(target, property) {
              const value = Reflect.get(target, property, target) as unknown
              if (property !== 'query' || typeof value !== 'function') {
                return typeof value === 'function' ? value.bind(target) : value
              }
              return async (sql: string, params?: unknown[]) => {
                if (!raced && sql.includes('INSERT INTO relay_assignments')) {
                  raced = true
                  await target.query(
                    `INSERT INTO relay_assignments
                     (user_id, relay_host_id, cell_id, assignment_epoch, lease_expires_at, last_activity_at,
                      reserved_controls, reserved_splices, reserved_invites, pending_installs,
                      pending_confirmations, migration_leases)
                     VALUES ('user-1', ?, ?, 7, ?, ?, 0, 0, 0, 0, 0, 0)`,
                    [lowHost, GCE_CELL.id, Date.now() + 90_000, Date.now()]
                  )
                }
                return await target.query(sql, params)
              }
            }
          })
        )
      )
    )
    expect(await r.assign(lowHost, retry)).toBe(OTHER_URL)
    expect(raced).toBe(true)
    expect(r.pushes).toEqual([])
    expect(r.outcomes()).toEqual(['judged', 'judged_no_row', 'deferred_not_general'])
  })

  it("flag on: over this director's locked push cap the move defers to today's placement (deferred_edge_busy), never 503", async () => {
    const d = await director({ capped: true })
    d.hangPushes()
    const first = d.ask(lowHost, retry)
    await vi.waitFor(() => expect(d.pushed()).toEqual([lowHost]))
    // The one push slot is held: the second host is placed as today, deferred before the move
    // opens a transaction (no row lock, no pooled connection held for it).
    const locked = vi.spyOn(d.database, 'queryLocked')
    const opened = vi.spyOn(d.database, 'transaction')
    expect(await d.assign(otherLowHost, retry)).toBe(OTHER_URL)
    expect(locked).not.toHaveBeenCalled()
    expect(opened).not.toHaveBeenCalled()
    expect(d.pushed()).toEqual([lowHost])
    d.release()
    expect((await first).status).toBe(200)
    expect(d.outcomes()).toEqual(['judged', 'judged_no_row', 'judged', 'judged_no_row', 'deferred_edge_busy', 'moved'])
    // (Inline transactions here never roll back, so the deferred insert's row is not checked: on
    // Postgres the deferral rolls it back and today's placement writes the row.)
  })

  it("flag on: a second ask of the same host while its first move holds the cap's slot goes to the row lock, never deferred to GCE", async () => {
    const d = await director({ capped: true })
    d.hangPushes()
    const first = d.ask(lowHost, retry)
    await vi.waitFor(() => expect(d.pushed()).toEqual([lowHost]))
    // The second ask was judged before the first's row was written.
    d.judge.mockResolvedValueOnce({ by: 'general', region: 'us-central1', cellId: null })
    const second = await d.ask(lowHost, retry)
    // (Inline transactions: the first move's row is already visible, so the second is answered on
    // the edge; on Postgres its NOWAIT row lock answers busy instead.) Never today's placement.
    expect(second.status).toBe(200)
    expect(((await second.json()) as { cellUrl: string }).cellUrl).toBe(EDGE_URL)
    expect(d.assignments.assign).not.toHaveBeenCalled()
    d.release()
    expect((await first).status).toBe(200)
    expect(d.outcomes()).not.toContain('deferred_edge_busy')
    expect(d.pushed()).toEqual([lowHost])
  })

  it('flag on: push failures defer, a row another director holds answers 503, each counted', async () => {
    for (const [error, outcome, status] of [
      [new EdgeMoveDeferredError('push_failed'), 'deferred_push_failed', 200],
      [new EdgeMoveDeferredError('edge_busy'), 'deferred_edge_busy', 200],
      [new EdgeMoveBusyError(), 'busy', 503]
    ] as const) {
      const d = await director()
      await d.connected(lowHost)
      vi.spyOn(d.edge, 'moveToEdge').mockRejectedValueOnce(error)
      const response = await d.ask(lowHost, rebind)
      expect(response.status).toBe(status)
      expect(d.outcomes()).toEqual(['judged', outcome])
    }
  })

  it('flag on: a named-region ask is judged by the ask', async () => {
    const d = await director({ flags: generalFlags({ regionRolloutPermille: { ...FULL, 'asia-east2': 500 } }) })
    await d.connected(splitHost, 'us-central1')
    expect(await d.assign(splitHost, { preferredRegion: 'asia-east2', reconnect: true })).toBe(OTHER_URL)
    expect(await d.lastJudgement()).toEqual({ by: 'ask', region: 'asia-east2' })
    expect(d.outcomes()).toEqual([])
  })

  it('flag on: the judgement costs the one read it always made, row or none', async () => {
    const d = await director()
    await d.connected(lowHost)
    const rule = d.store.edgeDrainCellRule()
    const query = vi.spyOn(d.database, 'query')
    expect(await d.edge.judgeCohort(d.identityOf(lowHost), undefined, rule, 'US')).toMatchObject({ by: 'general' })
    expect(query).toHaveBeenCalledTimes(1)
    expect(await d.edge.judgeCohort(d.identityOf(otherLowHost), undefined, rule, 'US')).toMatchObject({ by: 'general' })
    expect(query).toHaveBeenCalledTimes(2)
  })
})

describe('director/edge.json regionlessGeneralCountryRegions and regionlessGeneralPermille', () => {
  const body = (flags: Record<string, unknown>) => ({ v: 1, flags: { mode: 'on', ...flags } })
  it('parse an upper-cased country map and a permille; a bad value drops only that key and keeps the last applied', () => {
    const good = parseEdgeControlOver(
      body({ regionlessGeneralCountryRegions: { us: 'us-central1', JP: 'asia-east2' }, regionlessGeneralPermille: 10 }),
      undefined
    )!
    expect(good.flags).toMatchObject({
      regionlessGeneralCountryRegions: { US: 'us-central1', JP: 'asia-east2' },
      regionlessGeneralPermille: 10
    })
    expect(good.ignoredKeys).toEqual([])
    for (const bad of [
      { regionlessGeneralCountryRegions: { US: 'europe-west1' } },
      { regionlessGeneralCountryRegions: { USA: 'us-central1' } },
      { regionlessGeneralCountryRegions: { us: 'us-central1', US: 'us-central1' } },
      { regionlessGeneralCountryRegions: ['US'] },
      { regionlessGeneralPermille: 1001 },
      { regionlessGeneralPermille: '10' }
    ]) {
      const parsed = parseEdgeControlOver(body({ ...bad, cohortRegion: 'host' }), good.flags)!
      expect(parsed.ignoredKeys).toEqual(Object.keys(bad))
      // The rest of the object applies; the bad key keeps its last applied value.
      expect(parsed.flags.cohortRegion).toBe('host')
      const key = Object.keys(bad)[0] as keyof EdgeControlFlags
      expect(parsed.flags[key]).toEqual(good.flags[key])
    }
    // Absent: neither key.
    const none = parseEdgeControlOver(body({}), good.flags)!
    expect(none.flags).not.toHaveProperty('regionlessGeneralCountryRegions')
    expect(none.flags).not.toHaveProperty('regionlessGeneralPermille')
  })
})

describe('regionless general cohort counters', () => {
  it('log one aggregate line per minute under their own event, with no host or account ids', () => {
    let now = 0
    const lines: string[] = []
    const counters = new RegionlessGeneralCohortCounters(() => now, (line) => lines.push(line))
    counters.record('judged')
    counters.record('judged_no_row')
    counters.record('moved')
    counters.record('judged')
    counters.record('deferred_edge_busy')
    now = 60_000
    counters.record('judged')
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        event: 'orca_relay_edge_regionless_general_cohort',
        judged: 2,
        judged_no_row: 1,
        unknown_country: 0,
        unmapped_country: 0,
        moved: 1,
        not_in_cohort: 0,
        deferred_units_held: 0,
        deferred_push_failed: 0,
        deferred_edge_busy: 1,
        deferred_not_general: 0,
        busy: 0
      }
    ])
  })
})
