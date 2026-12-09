import { afterEach, describe, expect, it, vi } from 'vitest'
import { RelayAssignmentStore } from './assignment/assignment-store.js'
import type { RelayCellConfig, RelayConfig } from './config.js'
import { openInMemoryRelayDatabase, type RelayDatabase } from './database.js'
import { EDGE_CELL_ID, EdgeAssignments, type EdgeRelayConfig } from './edge-relay.js'
import { relayHostLogDigest } from './relay-host-log-digest.js'

const fakes = vi.hoisted(() => ({
  verifyRelayToken: vi.fn(async (token: string) => ({ sub: 'user-1', relayHostId: token }))
}))

vi.mock('./relay-token-verifier.js', () => ({
  createRelayTokenVerifier: () => fakes.verifyRelayToken,
  readBearer: (value: string | undefined) => value?.replace(/^Bearer /, '') ?? null
}))

import { createRelayApp } from './app.js'

// ORCA_RELAY_EDGE_RESOLVE_NO_PLACEMENT: a phone's /v1/resolve of a host that is not on the edge and
// has no live row placed the (offline) host on a GCE cell. Once no general cell admits, that
// placement fails; with the flag resolve places nothing and answers 503 host_unassigned until the
// desktop's own /v1/assign places the host.

const EDGE_URL = 'https://edge.relay.example.test'
const GCE_CELL: RelayCellConfig = {
  id: 'production-gce-g1',
  url: 'https://g1.relay.example.test',
  capacityRequests: 1_000,
  region: 'us-central1'
}
const INCARNATION = '33333333-3333-4333-8333-333333333333'
const HOST = 'resolvenoplace01'
const EDGE_HOST = 'resolveedgehost1'
const RESUME_TOKEN = 'r'.repeat(43)

const databases: RelayDatabase[] = []
afterEach(async () => {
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
    publicResolveConcurrency: 2,
    publicResolveWaitMs: 5_000,
    // No per-host minimum interval, so a phone's re-ask right after the desktop's is admitted.
    publicAssignmentRetryAfterSeconds: 0,
    dataDir: './data'
  }
}

// A director with a seeded edge (EDGE_HOST in its cohort) and a real assignment store with one
// live, general GCE cell.
async function director(options: { flag: boolean; cellLive?: boolean }) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const database = await openInMemoryRelayDatabase()
  databases.push(database)
  const store = new RelayAssignmentStore(database, Date.now, { requireLiveCells: true })
  await store.reconcileCells([GCE_CELL], true)
  await store.recordCellHeartbeat({
    cellId: GCE_CELL.id,
    cellUrl: GCE_CELL.url,
    cellIncarnation: INCARNATION,
    startedAt: Date.now() - 1_000,
    ready: true,
    observedRequests: 0,
    region: 'us-central1'
  })
  await database.query(`UPDATE relay_cell_admission SET admission_state = 'general', roll_isolated_at = NULL WHERE cell_id = ?`, [
    GCE_CELL.id
  ])
  // The last general cell retired: nothing live admits a placement.
  if (options.cellLive === false) {
    await database.query(`UPDATE relay_cell_runtime SET ready = 0 WHERE cell_id = ?`, [GCE_CELL.id])
  }
  const edgeConfig: EdgeRelayConfig = {
    cellUrl: EDGE_URL,
    rolloutPercent: 0,
    allowHosts: new Set([EDGE_HOST]),
    denyHosts: new Set(),
    regions: new Set(['us-central1']),
    ...(options.flag ? { resolveNoPlacement: true } : {})
  }
  const edge = new EdgeAssignments(database, edgeConfig)
  await edge.ensureEdgeCell()
  const assign = vi.spyOn(store, 'assign')
  // Two directors on one database: in-process admission already serializes one host's asks
  // (host-in-flight), so a real race is the phone on one director and the desktop on another.
  const makeApp = () =>
    createRelayApp(relayConfig(), {
      store: { resolveResume: vi.fn(async () => ({ userId: 'user-1' })) } as never,
      assignments: store as never,
      edgeAssignments: edge,
      drain: vi.fn(),
      ready: vi.fn(async () => true)
    })
  const phoneDirector = makeApp()
  const desktopDirector = makeApp()
  const resolve = async (relayHostId = HOST) =>
    await phoneDirector.request('/v1/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, relayHostId, resumeToken: RESUME_TOKEN })
    })
  const desktopAssign = async (relayHostId = HOST) =>
    await desktopDirector.request('/v1/assign', {
      method: 'POST',
      headers: { authorization: `Bearer ${relayHostId}`, 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, relayHostId, preferredRegion: 'us-central1' })
    })
  const rows = async (relayHostId = HOST) =>
    await database.query(
      `SELECT cell_id, assignment_epoch FROM relay_assignments WHERE user_id = 'user-1' AND relay_host_id = ?`,
      [relayHostId]
    )
  const logged = () => warn.mock.calls.map(([line]) => String(line))
  return { database, store, edge, assign, resolve, desktopAssign, rows, logged }
}

// The phone's view: mobile/src/transport/mobile-relay-resume-director.ts parses a 200 strictly and
// turns any other status into RelayDirectorHttpError(status, Retry-After); only 401 is a verdict
// (credential-refused), every other status is retried.
async function phoneView(response: Response) {
  const text = await response.text()
  return {
    status: response.status,
    retryAfter: response.headers.get('retry-after'),
    body: JSON.parse(text) as Record<string, unknown>
  }
}

describe('ORCA_RELAY_EDGE_RESOLVE_NO_PLACEMENT', () => {
  it('flag off: resolve of a host with no row places it on the GCE cell, byte for byte as before', async () => {
    const h = await director({ flag: false })
    const response = await h.resolve()
    expect(response.status).toBe(200)
    expect(response.headers.get('retry-after')).toBeNull()
    const body = (await response.json()) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['assignmentEpoch', 'cellUrl', 'leaseExpiresAt', 'v'])
    expect(body).toMatchObject({ v: 1, cellUrl: GCE_CELL.url })
    expect(h.assign).toHaveBeenCalledTimes(1)
    expect(await h.rows()).toEqual([expect.objectContaining({ cell_id: GCE_CELL.id })])
    expect(h.logged().some((line) => line.includes('host_unassigned'))).toBe(false)
  })

  it('flag off: with no general cell left the placement fails as today (503, no Retry-After)', async () => {
    const h = await director({ flag: false, cellLive: false })
    const response = await h.resolve()
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBeNull()
    expect(h.assign).toHaveBeenCalledTimes(1)
  })

  it('flag on: a host with no row is not placed; the phone is told to retry', async () => {
    const h = await director({ flag: true })
    const view = await phoneView(await h.resolve())
    expect(view).toEqual({ status: 503, retryAfter: '15', body: { error: 'host_unassigned' } })
    expect(h.assign).not.toHaveBeenCalled()
    expect(await h.rows()).toEqual([])
    const line = h.logged().find((entry) => entry.includes('reason=host_unassigned'))
    expect(line).toBe(
      '[orca-relay] assignment rejected route=resolve lane=none hinted=false reason=host_unassigned' +
        ` host=${relayHostLogDigest(HOST)} retryAfter=15`
    )
  })

  it('flag on: the same answer with no general cell left (no placement is attempted)', async () => {
    const h = await director({ flag: true, cellLive: false })
    expect(await phoneView(await h.resolve())).toEqual({
      status: 503,
      retryAfter: '15',
      body: { error: 'host_unassigned' }
    })
    expect(h.assign).not.toHaveBeenCalled()
  })

  it('flag on: a row on a cell that is no longer live is not re-placed', async () => {
    const h = await director({ flag: true })
    const placed = await h.store.assign({ userId: 'user-1', relayHostId: HOST })
    h.assign.mockClear()
    // The cell retires: no longer ready, so the row reads as no answer.
    await h.database.query(`UPDATE relay_cell_runtime SET ready = 0 WHERE cell_id = ?`, [GCE_CELL.id])
    expect(await h.store.resolve({ userId: 'user-1', relayHostId: HOST })).toBeNull()
    expect((await phoneView(await h.resolve())).status).toBe(503)
    expect(h.assign).not.toHaveBeenCalled()
    expect(await h.rows()).toEqual([
      expect.objectContaining({ cell_id: GCE_CELL.id, assignment_epoch: placed.assignmentEpoch })
    ])
  })

  it('flag on: a host with a live row is answered from it, unchanged', async () => {
    const h = await director({ flag: true })
    const placed = await h.store.assign({ userId: 'user-1', relayHostId: HOST })
    h.assign.mockClear()
    const response = await h.resolve()
    expect(response.status).toBe(200)
    const body = (await response.json()) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(['assignmentEpoch', 'cellUrl', 'leaseExpiresAt', 'v'])
    expect(body).toMatchObject({ v: 1, cellUrl: GCE_CELL.url, assignmentEpoch: placed.assignmentEpoch })
    expect(h.assign).not.toHaveBeenCalled()
  })

  it('flag on: a host on the edge is answered from the edge, unchanged', async () => {
    const h = await director({ flag: true })
    expect((await h.desktopAssign(EDGE_HOST)).status).toBe(200)
    const response = await h.resolve(EDGE_HOST)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ v: 1, cellUrl: EDGE_URL })
    expect(h.assign).not.toHaveBeenCalled()
  })

  it('flag on: once the desktop assigns, the phone\'s next resolve finds the desktop\'s cell', async () => {
    const h = await director({ flag: true })
    expect((await h.resolve()).status).toBe(503)
    const desktop = await h.desktopAssign()
    expect(desktop.status).toBe(200)
    const seated = (await desktop.json()) as { cellUrl: string; assignmentEpoch: number }
    const response = await h.resolve()
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ cellUrl: seated.cellUrl, assignmentEpoch: seated.assignmentEpoch })
  })

  it('flag on: the desktop places the host between the phone\'s read and its answer: no write, retry finds it', async () => {
    const h = await director({ flag: true })
    const read = h.store.resolve.bind(h.store)
    let seated: { cellUrl: string; assignmentEpoch: number } | undefined
    vi.spyOn(h.store, 'resolve').mockImplementationOnce(async (identity, options) => {
      const answer = await read(identity, options)
      // The phone has read no row; the desktop's ask (another director) lands now.
      const desktop = await h.desktopAssign()
      expect(desktop.status).toBe(200)
      seated = (await desktop.json()) as { cellUrl: string; assignmentEpoch: number }
      return answer
    })
    expect(await phoneView(await h.resolve())).toEqual({
      status: 503,
      retryAfter: '15',
      body: { error: 'host_unassigned' }
    })
    // The desktop's row stands untouched (today the phone's assign would have raced it for the row lock).
    expect(await h.rows()).toEqual([
      expect.objectContaining({ cell_id: GCE_CELL.id, assignment_epoch: seated!.assignmentEpoch })
    ])
    const retry = await h.resolve()
    expect(retry.status).toBe(200)
    expect(await retry.json()).toMatchObject({ cellUrl: seated!.cellUrl, assignmentEpoch: seated!.assignmentEpoch })
  })

  it('flag on: a resolve racing the desktop\'s assign on another director never writes, never answers another cell', async () => {
    const h = await director({ flag: true })
    for (let round = 0; round < 8; round += 1) {
      const host = `resolverace${String(round).padStart(5, '0')}`
      const [desktop, phone] = await Promise.all([h.desktopAssign(host), h.resolve(host)])
      expect(desktop.status).toBe(200)
      const seated = (await desktop.json()) as { cellUrl: string; assignmentEpoch: number }
      // Either the desktop's row was already there (answered from it), or the phone retries.
      if (phone.status === 200) {
        expect(await phone.json()).toMatchObject({ cellUrl: seated.cellUrl, assignmentEpoch: seated.assignmentEpoch })
      } else {
        expect(await phoneView(phone)).toEqual({ status: 503, retryAfter: '15', body: { error: 'host_unassigned' } })
      }
      // Exactly the desktop's one row; the phone's retry is answered from it.
      expect(await h.rows(host)).toEqual([
        expect.objectContaining({ cell_id: GCE_CELL.id, assignment_epoch: seated.assignmentEpoch })
      ])
      expect(await (await h.resolve(host)).json()).toMatchObject({ assignmentEpoch: seated.assignmentEpoch })
    }
  })

  it('flag on: a host the desktop moves onto the edge after the phone\'s edge check is not re-placed on GCE', async () => {
    const h = await director({ flag: true })
    // The phone's edge read misses; the desktop's move lands before its row read.
    vi.spyOn(h.edge, 'edgeAssignment').mockImplementationOnce(async () => {
      expect((await h.desktopAssign(EDGE_HOST)).status).toBe(200)
      return null
    })
    const response = await h.resolve(EDGE_HOST)
    // The edge row reads as no live answer; the phone retries rather than the host being pulled off.
    expect(response.status).toBe(503)
    expect(h.assign).not.toHaveBeenCalled()
    expect(await h.rows(EDGE_HOST)).toEqual([expect.objectContaining({ cell_id: EDGE_CELL_ID })])
    expect(await (await h.resolve(EDGE_HOST)).json()).toMatchObject({ cellUrl: EDGE_URL })
  })

  it('flag on: an unknown credential is still 401 (credential-refused on the phone), not 503', async () => {
    const h = await director({ flag: true })
    const app = createRelayApp(relayConfig(), {
      store: { resolveResume: vi.fn(async () => null) } as never,
      assignments: h.store as never,
      edgeAssignments: h.edge,
      drain: vi.fn(),
      ready: vi.fn(async () => true)
    })
    const response = await app.request('/v1/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, relayHostId: HOST, resumeToken: RESUME_TOKEN })
    })
    expect(response.status).toBe(401)
  })
})
