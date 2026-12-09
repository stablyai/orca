import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RelayConfig } from './config.js'
import { openInMemoryRelayDatabase, type RelayDatabase } from './database.js'
import type { EdgeControlFlags } from './edge-relay-control.js'
import { EdgeAssignments, edgeCohortBucketPermille, type EdgeRelayConfig } from './edge-relay.js'
import { parseIpCountryTable, type IpCountryLookup } from './ip-country.js'

const fakes = vi.hoisted(() => ({
  verifyRelayToken: vi.fn(async (token: string) => ({ sub: 'user-1', relayHostId: token }))
}))

vi.mock('./relay-token-verifier.js', () => ({
  createRelayTokenVerifier: () => fakes.verifyRelayToken,
  readBearer: (value: string | undefined) => value?.replace(/^Bearer /, '') ?? null
}))

import { createRelayApp } from './app.js'

const EDGE_URL = 'https://edge.relay.example.test'
const COHORT_HOST = 'edgecohorthost01'
const OTHER_HOST = 'gcehostnotinedge'

const databases: RelayDatabase[] = []
afterEach(async () => {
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

async function harness(
  options: {
    seeded?: boolean
    control?: () => EdgeControlFlags
    ipCountry?: IpCountryLookup
    ipCountryTrustedProxies?: ReadonlySet<string>
  } = {}
) {
  const database = await openInMemoryRelayDatabase()
  databases.push(database)
  const edgeConfig: EdgeRelayConfig = {
    cellUrl: EDGE_URL,
    rolloutPercent: 0,
    allowHosts: new Set([COHORT_HOST]),
    denyHosts: new Set(),
    regions: new Set(['us-central1']),
    ...(options.control ? { control: options.control } : {}),
    ...(options.ipCountry ? { ipCountry: options.ipCountry } : {}),
    ...(options.ipCountryTrustedProxies ? { ipCountryTrustedProxies: options.ipCountryTrustedProxies } : {})
  }
  const edge = new EdgeAssignments(database, edgeConfig)
  if (options.seeded !== false) await edge.ensureEdgeCell()
  const gce = {
    userId: 'user-1',
    cellId: 'us-c1',
    cellUrl: 'https://us-c1.relay.example.test',
    region: 'us-central1' as const,
    assignmentEpoch: 3,
    leaseExpiresAt: Date.now() + 90_000
  }
  const assignments = {
    assign: vi.fn(async (identity: { relayHostId: string }) => ({ ...gce, relayHostId: identity.relayHostId })),
    resolve: vi.fn(async () => null),
    exchangeRegionCorrection: vi.fn()
  }
  const plan = vi.fn(async () => ({ kind: 'database' }))
  const raiseEpochFloor = vi.fn()
  const store = { resolveResume: vi.fn(async () => ({ userId: 'user-1' })) }
  const app = createRelayApp(config(), {
    store: store as never,
    assignments: assignments as never,
    reservePlacement: { plan, raiseEpochFloor, rowEpochFloor: () => 0 } as never,
    edgeAssignments: edge,
    drain: vi.fn(),
    ready: vi.fn(async () => true)
  })
  const assign = async (relayHostId: string, extra: Record<string, unknown> = {}, forwardedFor?: string) =>
    await app.request('/v1/assign', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${relayHostId}`,
        'content-type': 'application/json',
        ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {})
      },
      body: JSON.stringify({ v: 1, relayHostId, preferredRegion: 'us-central1', ...extra })
    })
  const resolve = async (relayHostId: string) =>
    await app.request('/v1/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, relayHostId, resumeToken: 'r'.repeat(43) })
    })
  return { database, edge, assignments, plan, raiseEpochFloor, assign, resolve }
}

describe('director routes with the relay edge', () => {
  it('answers a cohort host on the edge before any other lane, with the exact wire shape', async () => {
    const h = await harness()
    const response = await h.assign(COHORT_HOST, { reconnect: true })
    expect(response.status).toBe(200)
    const body = (await response.json()) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['assignmentEpoch', 'cellUrl', 'lease', 'v'])
    expect(body).toMatchObject({ v: 1, cellUrl: EDGE_URL, assignmentEpoch: 1 })
    expect(h.plan).not.toHaveBeenCalled()
    expect(h.assignments.assign).not.toHaveBeenCalled()
    expect(h.assignments.resolve).not.toHaveBeenCalled()
    expect(h.raiseEpochFloor).toHaveBeenCalledWith({ userId: 'user-1', relayHostId: COHORT_HOST }, 1)
    // A re-ask keeps the epoch.
    expect(await (await h.assign(COHORT_HOST)).json()).toMatchObject({ assignmentEpoch: 1 })
  })

  it('keeps today\'s path for hosts outside the cohort', async () => {
    const h = await harness()
    const response = await h.assign(OTHER_HOST)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test' })
    expect(h.plan).toHaveBeenCalled()
    expect(h.assignments.assign).toHaveBeenCalled()
  })

  it('keeps today\'s path for everyone until the edge cell is seeded', async () => {
    const h = await harness({ seeded: false })
    const response = await h.assign(COHORT_HOST)
    expect(await response.json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test' })
  })

  it('keeps a host still holding units on its old cell there (no 503), moving it on a later ask', async () => {
    const h = await harness()
    await h.database.query(
      `INSERT INTO relay_assignments
       (user_id, relay_host_id, cell_id, assignment_epoch, lease_expires_at, last_activity_at,
        reserved_controls, reserved_splices, reserved_invites, pending_installs,
        pending_confirmations, migration_leases)
       VALUES ('user-1', ?, 'us-c1', 5, 0, 0, 1, 0, 0, 0, 0, 0)`,
      [COHORT_HOST]
    )
    const response = await h.assign(COHORT_HOST)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test' })
    expect(h.assignments.assign).toHaveBeenCalled()
  })

  it('moveOwnControl drain: moves a host holding only its own control on its drain reconnect', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const flags: EdgeControlFlags = { mode: 'on' }
    const h = await harness({ control: () => flags })
    await h.database.query(
      `INSERT INTO relay_assignments
       (user_id, relay_host_id, cell_id, assignment_epoch, lease_expires_at, last_activity_at,
        reserved_controls, reserved_splices, reserved_invites, pending_installs,
        pending_confirmations, migration_leases)
       VALUES ('user-1', ?, 'us-c1', 5, 0, 0, 1, 0, 0, 0, 0, 0)`,
      [COHORT_HOST]
    )
    await h.database.query(
      `INSERT INTO relay_assignment_activity_leases
       (user_id, relay_host_id, activity_id, activity_kind, cell_id, request_units, expires_at, updated_at)
       VALUES ('user-1', ?, 'control:us-c1:1', 'control', 'us-c1', 1, 99999999999999, 0)`,
      [COHORT_HOST]
    )
    const deferrals = () =>
      warn.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.includes('orca_relay_edge_move_deferred'))
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    // Flag absent: deferred, and the log counts it as own-control-only.
    expect(await (await h.assign(COHORT_HOST, { reconnect: true })).json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test' })
    expect(deferrals()).toEqual([
      {
        event: 'orca_relay_edge_move_deferred',
        reason: 'relay_edge_move_deferred:units_held',
        ownControlOnly: true,
        held: { controls: 1, splices: 0, invites: 0, installs: 0, confirmations: 0, migrationLeases: 0 },
        stale: { candidate: false }
      }
    ])
    // Which asks qualify is edgeMoveOwnControlAsk's (edge-relay-move-own-control.test.ts).
    flags.moveOwnControl = 'drain'
    const moved = await h.assign(COHORT_HOST, { reconnect: true })
    expect(await moved.json()).toMatchObject({ cellUrl: EDGE_URL, assignmentEpoch: 6 })
    expect(h.raiseEpochFloor).toHaveBeenCalledWith({ userId: 'user-1', relayHostId: COHORT_HOST }, 6)
    warn.mockRestore()
  })

  it('answers a phone /v1/resolve for an edge host from the edge row, with the exact wire shape', async () => {
    const h = await harness()
    await h.assign(COHORT_HOST)
    const response = await h.resolve(COHORT_HOST)
    expect(response.status).toBe(200)
    const body = (await response.json()) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['assignmentEpoch', 'cellUrl', 'leaseExpiresAt', 'v'])
    expect(body).toMatchObject({ v: 1, cellUrl: EDGE_URL, assignmentEpoch: 1 })
    expect(h.assignments.resolve).not.toHaveBeenCalled()
    expect(h.assignments.assign).not.toHaveBeenCalled()
  })

  it('never moves a host on a phone resolve', async () => {
    const h = await harness()
    const response = await h.resolve(COHORT_HOST)
    expect(await response.json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test' })
    expect(await h.edge.edgeAssignment({ userId: 'user-1', relayHostId: COHORT_HOST })).toBeNull()
  })

  it('skips the edge row read for hosts above the leave ceiling, on assign and resolve', async () => {
    const flags: EdgeControlFlags = { mode: 'on', rolloutPermille: 0, leaveCeilingPermille: 10 }
    const h = await harness({ control: () => flags })
    vi.spyOn(h.edge, 'pushes', 'get').mockReturnValue(true)
    const leave = vi.spyOn(h.edge, 'leaveEdge').mockResolvedValue(false)
    const read = vi.spyOn(h.edge, 'edgeAssignment')
    const hosts = ['outsidehost00001', 'outsidehost00002', 'outsidehost00003', 'outsidehost00004']
    const [above, other] = hosts.filter((host) => edgeCohortBucketPermille(host) >= 10)
    expect((await h.assign(above!)).status).toBe(200)
    await h.resolve(above!)
    expect(leave).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    // Without a ceiling every host reads, as before.
    delete flags.leaveCeilingPermille
    expect((await h.assign(other!)).status).toBe(200)
    await h.resolve(other!)
    expect(leave).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledTimes(1)
    // With the ceiling, a host under it (here: everyone under 1000) still reads.
    flags.leaveCeilingPermille = 1000
    const third = hosts.find((host) => host !== above && host !== other)!
    expect((await h.assign(third)).status).toBe(200)
    await h.resolve(third)
    expect(leave).toHaveBeenCalledTimes(2)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('keeps an excluded country off a region by the last forwarded hop, and tallies region × country', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const flags: EdgeControlFlags = {
      mode: 'on',
      regionRolloutPermille: { 'asia-east2': 1000 },
      regionExcludeCountries: { 'asia-east2': ['CN'] }
    }
    const ipCountry = parseIpCountryTable('192.0.2.0,192.0.2.127,CN\n192.0.2.128,192.0.2.255,HK\n')
    const h = await harness({ control: () => flags, ipCountry })
    const asia = { preferredRegion: 'asia-east2' }
    // A forged leading entry does not count: the last hop is the client.
    const fromChina = await h.assign(OTHER_HOST, asia, '192.0.2.200, 192.0.2.1')
    expect(await fromChina.json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test' })
    const fromHongKong = await h.assign(OTHER_HOST, asia, '192.0.2.200')
    expect(await fromHongKong.json()).toMatchObject({ cellUrl: EDGE_URL })
    // Unknown country: not excluded by default.
    expect(await (await h.assign('unknowncountry01', asia)).json()).toMatchObject({ cellUrl: EDGE_URL })
    h.edge.regionCountries.flush()
    const tallies = warn.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .filter((event) => event.event === 'orca_relay_edge_region_country')
    expect(tallies).toEqual([
      { event: 'orca_relay_edge_region_country', windowMs: 60_000, counts: { 'asia-east2': { CN: 1, HK: 1, unknown: 1 } } }
    ])
    warn.mockRestore()
  })

  it('with a trusted load balancer address takes the client before it, and the last hop on the direct path', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const flags: EdgeControlFlags = {
      mode: 'on',
      regionRolloutPermille: { 'asia-east2': 1000 },
      regionExcludeCountries: { 'asia-east2': ['CN'] }
    }
    // 198.51.100.250 stands in for the balancer's (US) address.
    const ipCountry = parseIpCountryTable(
      '192.0.2.0,192.0.2.127,CN\n192.0.2.128,192.0.2.255,HK\n198.51.100.0,198.51.100.255,US\n'
    )
    const h = await harness({ control: () => flags, ipCountry, ipCountryTrustedProxies: new Set(['198.51.100.250']) })
    const asia = { preferredRegion: 'asia-east2' }
    // `<client>, <lb>`: the client is China, so excluded; a forged leading entry does not count.
    const fromChina = await h.assign(OTHER_HOST, asia, '192.0.2.200, 192.0.2.1, 198.51.100.250')
    expect(await fromChina.json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test' })
    // Direct (no balancer hop): the last entry is the client, China, also excluded; the forged
    // Hong Kong entry before it does not count.
    const directChina = await h.assign('directchinahost1', asia, '192.0.2.200, 192.0.2.1')
    expect(await directChina.json()).toMatchObject({ cellUrl: 'https://us-c1.relay.example.test' })
    // A forged China entry before a Hong Kong client is not the client.
    const fromHongKong = await h.assign('hongkonghost0001', asia, '192.0.2.1, 192.0.2.200, 198.51.100.250')
    expect(await fromHongKong.json()).toMatchObject({ cellUrl: EDGE_URL })
    // Only the balancer's own address: unknown (not excluded), never its country.
    expect(await (await h.assign('balanceronly0001', asia, '198.51.100.250')).json()).toMatchObject({ cellUrl: EDGE_URL })
    h.edge.regionCountries.flush()
    const tallies = warn.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .filter((event) => event.event === 'orca_relay_edge_region_country')
    expect(tallies).toEqual([
      { event: 'orca_relay_edge_region_country', windowMs: 60_000, counts: { 'asia-east2': { CN: 2, HK: 1, unknown: 1 } } }
    ])
    warn.mockRestore()
  })
})
