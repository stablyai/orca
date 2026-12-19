import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'
import type pg from 'pg'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRelayApp } from './app.js'
import type { RelayAssignmentStore } from './assignment/assignment-store.js'
import { loadRelayConfig } from './config.js'
import type { RelayCredentialStore } from './credentials/credential-store.js'
import type { RelayDatabase } from './database/database.js'
import { PostgresPoolPressure } from './database/postgres-pool-pressure.js'
import { EdgeAdminUnavailableError, type EdgeAdmin } from './edge-admin-client.js'
import {
  EDGE_CELL_ID,
  EDGE_MOVE_BUSY_RETRY_AFTER_SECONDS,
  EdgeAssignments,
  EdgeMoveBusyError,
  classifyEdgeAssignmentFailure
} from './edge-relay.js'
import {
  RelayObservability,
  type EdgeAssignmentDirection,
  type EdgeAssignmentFailureCause,
  type RelayProcessCounts
} from './observability/relay-observability.js'

const EMPTY_COUNTS: RelayProcessCounts = {
  totalConnections: 0,
  preAuthConnections: 0,
  controls: 0,
  splices: 0,
  pendingSplices: 0,
  queuedBytes: 0,
  databasePoolTotal: 0,
  databasePoolIdle: 0,
  databasePoolWaiting: 0,
  databasePoolWaitersMax: 0,
  databasePoolOldestWaitMs: 0,
  databasePoolWaitMsMax: 0
}

const HOST_ID = 'RelayHostId00001'
const USER_ID = 'user-secret-id-001'

async function makeAcquireError(error: Error): Promise<Error> {
  const fakePool = {
    totalCount: 0,
    idleCount: 0,
    waitingCount: 0,
    options: { max: 3, connectionTimeoutMillis: 2_000 },
    connect: () => Promise.reject(error)
  } as unknown as pg.Pool
  const pressure = new PostgresPoolPressure(fakePool)
  try {
    await pressure.connect()
  } catch (caught) {
    return caught as Error
  }
  throw new Error('expected connect to reject')
}

async function createDirectorHarness(options: {
  inCohort: boolean
  edgeError: Error
}) {
  const pair = await generateKeyPair('ES256', { extractable: true })
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'test-k1', alg: 'ES256', use: 'sig' }
  const localJwks = createLocalJWKSet({ keys: [jwk] })
  const relayJwks = Object.assign(
    (...args: Parameters<typeof localJwks>) => localJwks(...args),
    {
      jwks: () => ({ keys: [jwk] }),
      reload: async () => {}
    }
  )
  const token = await new SignJWT({
    prof: 'profile-1',
    relayHostId: HOST_ID,
    purpose: 'host-control'
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'test-k1' })
    .setIssuer('https://auth.orca.test')
    .setSubject(USER_ID)
    .setAudience('orca-relay')
    .setExpirationTime('5m')
    .sign(pair.privateKey)

  const config = loadRelayConfig({
    ORCA_RELAY_ROLE: 'director',
    ORCA_RELAY_CELL_ID: 'director',
    ORCA_RELAY_CELL_URL: 'https://relay.orca.test',
    ORCA_RELAY_PUBLIC_URL: 'https://relay.orca.test',
    ORCA_RELAY_AUTH_ISSUER: 'https://auth.orca.test',
    ORCA_RELAY_JWKS_URL: 'https://auth.orca.test/.well-known/jwks.json',
    ORCA_RELAY_ADMIN_AUDIENCE: 'https://relay.orca.test/admin',
    ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT: 'deploy@orca.test.iam.gserviceaccount.com',
    ORCA_RELAY_CELLS_JSON: JSON.stringify([
      { id: 'cell-1', url: 'https://cell-1.orca.test', region: 'us-central1', capacityRequests: 100 }
    ]),
    ORCA_RELAY_ASSIGNMENT_SIGNING_KEY: 's'.repeat(40),
    ORCA_RELAY_PUBLIC_ASSIGNMENTS_ENABLED: 'true'
  })

  const flushed: Record<string, unknown>[] = []
  const observability = new RelayObservability(
    { role: 'director', cellId: 'director', region: 'us-central1' },
    (entry) => flushed.push(entry)
  )

  const edgeAssignments = {
    ready: true,
    pushes: true,
    config: {
      cellUrl: 'https://edge.orca.test',
      rolloutPercent: options.inCohort ? 100 : 0,
      allowHosts: new Set<string>(),
      denyHosts: new Set<string>(),
      allowUsers: new Set<string>(),
      regions: new Set(['us-central1'] as const)
    },
    leaveEdge: vi.fn(async () => {
      throw options.edgeError
    }),
    moveToEdge: vi.fn(async () => {
      throw options.edgeError
    }),
    fenceAway: vi.fn(async () => true)
  } as unknown as EdgeAssignments

  const app = createRelayApp(config, {
    store: {} as RelayCredentialStore,
    assignments: {} as RelayAssignmentStore,
    drain: () => {},
    ready: async () => true,
    relayJwks,
    edgeAssignments,
    recordAssignmentUnavailable: (cause) => observability.recordAssignmentUnavailable(cause)
  })

  return { app, token, observability, flushed }
}

describe('classifyEdgeAssignmentFailure', () => {
  it('classifies every edge rejection cause tag', async () => {
    expect(classifyEdgeAssignmentFailure(new EdgeMoveBusyError('lock_held'))).toBe('edge-move-busy')
    expect(classifyEdgeAssignmentFailure(new Error('timeout exceeded when trying to connect'))).toBe(
      'pool-wait'
    )
    expect(
      classifyEdgeAssignmentFailure(new Error('Connection terminated due to connection timeout'))
    ).toBe('dial-failed')
    expect(
      classifyEdgeAssignmentFailure(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    ).toBe('dial-failed')
    expect(
      classifyEdgeAssignmentFailure(Object.assign(new Error('unable to establish'), { code: '08001' }))
    ).toBe('dial-failed')

    // Socket reset during acquire is dial-failed; mid-statement socket reset is connection-terminated.
    const acquireReset = await makeAcquireError(
      Object.assign(new Error('socket reset'), { code: 'ECONNRESET' })
    )
    expect(classifyEdgeAssignmentFailure(acquireReset)).toBe('dial-failed')
    expect(
      classifyEdgeAssignmentFailure(Object.assign(new Error('socket reset'), { code: 'ECONNRESET' }))
    ).toBe('connection-terminated')

    expect(
      classifyEdgeAssignmentFailure(new Error('Connection terminated unexpectedly'))
    ).toBe('connection-terminated')
    expect(
      classifyEdgeAssignmentFailure(Object.assign(new Error('admin shutdown'), { code: '57P01' }))
    ).toBe('connection-terminated')
    expect(
      classifyEdgeAssignmentFailure(Object.assign(new Error('statement timeout'), { code: '57014' }))
    ).toBe('other')
    expect(
      classifyEdgeAssignmentFailure(Object.assign(new Error('deadlock'), { code: '40P01' }))
    ).toBe('other')
  })
})

describe('EdgeAssignments busy detail tags', () => {
  it('tags lock_held on moveToEdge NOWAIT contention and export_busy/export_unavailable on leaveEdge', async () => {
    const lockDb = {
      dialect: 'postgres',
      query: vi.fn(async () => []),
      queryLocked: vi.fn(async () => {
        throw new Error('database_lock_unavailable')
      }),
      transaction: async <T>(op: (tx: RelayDatabase) => Promise<T>) => await op(lockDb)
    } as unknown as RelayDatabase
    const edgeLock = new EdgeAssignments(lockDb, {
      cellUrl: 'https://edge.orca.test',
      rolloutPercent: 100,
      allowHosts: new Set<string>(),
      denyHosts: new Set<string>(),
      regions: new Set(['us-central1'] as const)
    })
    await expect(
      edgeLock.moveToEdge({ userId: USER_ID, relayHostId: HOST_ID }, 0, 'us-central1')
    ).rejects.toMatchObject({ message: 'relay_edge_move_busy', detail: 'lock_held' })

    const onEdgeDb = {
      dialect: 'postgres',
      query: vi.fn(async () => [{ cell_id: EDGE_CELL_ID }]),
      queryLocked: vi.fn(async () => []),
      transaction: async <T>(op: (tx: RelayDatabase) => Promise<T>) => await op(onEdgeDb)
    } as unknown as RelayDatabase

    const busyAdmin = {
      exportHost: vi.fn(async () => ({ outcome: 'busy' as const }))
    } as unknown as EdgeAdmin
    const edgeExportBusy = new EdgeAssignments(
      onEdgeDb,
      {
        cellUrl: 'https://edge.orca.test',
        rolloutPercent: 0,
        allowHosts: new Set<string>(),
        denyHosts: new Set<string>(),
        regions: new Set(['us-central1'] as const)
      },
      () => 1_000,
      busyAdmin
    )
    ;(edgeExportBusy as unknown as { seeded: boolean }).seeded = true
    await expect(
      edgeExportBusy.leaveEdge({ userId: USER_ID, relayHostId: HOST_ID })
    ).rejects.toMatchObject({ message: 'relay_edge_move_busy', detail: 'export_busy' })

    const unavailAdmin = {
      exportHost: vi.fn(async () => {
        throw new EdgeAdminUnavailableError('edge_503')
      })
    } as unknown as EdgeAdmin
    const edgeExportUnavail = new EdgeAssignments(
      onEdgeDb,
      {
        cellUrl: 'https://edge.orca.test',
        rolloutPercent: 0,
        allowHosts: new Set<string>(),
        denyHosts: new Set<string>(),
        regions: new Set(['us-central1'] as const),
        exportSkipAfterMs: 60_000
      },
      () => 1_000,
      unavailAdmin
    )
    ;(edgeExportUnavail as unknown as { seeded: boolean }).seeded = true
    await expect(
      edgeExportUnavail.leaveEdge({ userId: USER_ID, relayHostId: HOST_ID })
    ).rejects.toMatchObject({ message: 'relay_edge_move_busy', detail: 'export_unavailable' })
  })
})

describe('director /v1/assign pre-admission edge 503 accounting and structured logs', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const cases: {
    cause: EdgeAssignmentFailureCause
    buildError: () => Promise<Error> | Error
    expectedCode: string
    expectedBusyDetail?: string
  }[] = [
    {
      cause: 'pool-wait',
      buildError: () => new Error('timeout exceeded when trying to connect'),
      expectedCode: 'unknown'
    },
    {
      cause: 'dial-failed',
      buildError: () => new Error('Connection terminated due to connection timeout'),
      expectedCode: 'unknown'
    },
    {
      cause: 'connection-terminated',
      buildError: () => makeAcquireError(new Error('Connection terminated unexpectedly')),
      expectedCode: 'unknown'
    },
    {
      cause: 'edge-move-busy',
      buildError: () => new EdgeMoveBusyError('lock_held'),
      expectedCode: 'unknown',
      expectedBusyDetail: 'lock_held'
    },
    {
      cause: 'other',
      buildError: () => Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }),
      expectedCode: '57014'
    }
  ]

  for (const direction of ['enter', 'leave'] as const satisfies readonly EdgeAssignmentDirection[]) {
    for (const testCase of cases) {
      it(`records ${direction}/${testCase.cause} in assign503sByCauseDelta, assignNonDrain503sDelta, and one structured log line without tokens/PII`, async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const error = await testCase.buildError()
        const { app, token, observability, flushed } = await createDirectorHarness({
          inCohort: direction === 'enter',
          edgeError: error
        })

        const response = await app.request('https://relay.orca.test/v1/assign', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json'
          },
          body: JSON.stringify({
            v: 1,
            relayHostId: HOST_ID,
            preferredRegion: 'us-central1',
            reconnect: true
          })
        })

        expect(response.status).toBe(503)
        expect(response.headers.get('retry-after')).toBe(String(EDGE_MOVE_BUSY_RETRY_AFTER_SECONDS))
        expect(await response.json()).toEqual({ error: 'assignment_temporarily_unavailable' })

        observability.flush(EMPTY_COUNTS)
        expect(flushed).toHaveLength(1)
        const expectedMetricCause = `edge-${direction}-${testCase.cause}`
        expect(flushed[0]?.assign503sByCauseDelta).toEqual({ [expectedMetricCause]: 1 })
        expect(flushed[0]?.assignNonDrain503sDelta).toBe(1)

        const structuredLogs = warnSpy.mock.calls
          .map(([line]) => String(line))
          .filter((line) => line.startsWith('{'))
          .map((line) => ({ raw: line, parsed: JSON.parse(line) as Record<string, unknown> }))
          .filter(({ parsed }) => parsed.event === 'orca_relay_edge_assignment_rejected')

        expect(structuredLogs).toHaveLength(1)
        expect(structuredLogs[0]?.parsed).toEqual({
          event: 'orca_relay_edge_assignment_rejected',
          direction,
          cause: testCase.cause,
          ...(testCase.expectedBusyDetail ? { busyDetail: testCase.expectedBusyDetail } : {}),
          code: testCase.expectedCode,
          hinted: true
        })
        // No tokens or PII in the structured log line.
        expect(structuredLogs[0]?.raw).not.toContain(token)
        expect(structuredLogs[0]?.raw).not.toContain(HOST_ID)
        expect(structuredLogs[0]?.raw).not.toContain(USER_ID)
      })
    }
  }
})
