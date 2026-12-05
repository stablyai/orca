import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as AssignmentStoreModule from './assignment/assignment-store.js'
import type { RelayConfig } from './config.js'
import { openInMemoryRelayDatabase, type RelayDatabase } from './database.js'
import type * as ShadowSeatDirectoryModule from './shadow-seat-directory.js'

// STA-19512: the director's assignment store must read drain evidence from the seat-feed poller
// it builds after the store (relay-server.ts binds it late, as it does deadCellVerdict).
const captured = vi.hoisted(() => ({
  storeOptions: [] as { cellDraining?: (cellId: string, now: number) => boolean }[],
  cellDraining: vi.fn((cellId: string, _now: number) => cellId === 'cell-draining')
}))

vi.mock('./assignment/assignment-store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof AssignmentStoreModule>()
  class CapturingStore extends actual.RelayAssignmentStore {
    constructor(...args: ConstructorParameters<typeof actual.RelayAssignmentStore>) {
      super(...args)
      captured.storeOptions.push(args[2] ?? {})
    }
  }
  return { ...actual, RelayAssignmentStore: CapturingStore }
})

vi.mock('./shadow-seat-directory.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ShadowSeatDirectoryModule>()
  return {
    ...actual,
    startShadowSeatPoller: () => ({
      directory: new actual.ShadowSeatDirectory(),
      cells: () => [],
      startedAt: 0,
      tick: async () => {},
      deadCellVerdict: () => null,
      cellDraining: captured.cellDraining,
      stop: () => {}
    })
  }
})

import { createRelayServer } from './relay-server.js'

let database: RelayDatabase | undefined
let server: ReturnType<typeof createRelayServer>['server'] | undefined

afterEach(async () => {
  server?.close()
  await database?.close()
})

describe('relay server drain evidence wiring', () => {
  it('hands the poller’s cellDraining to the director’s assignment store', async () => {
    database = await openInMemoryRelayDatabase()
    const created = createRelayServer(config(), database)
    server = created.server
    const options = captured.storeOptions.at(-1)
    expect(options?.cellDraining).toBeTypeOf('function')
    expect(options?.cellDraining?.('cell-draining', 5)).toBe(true)
    expect(options?.cellDraining?.('cell-serving', 5)).toBe(false)
    expect(captured.cellDraining).toHaveBeenCalledWith('cell-draining', 5)
  })
})

function config(): RelayConfig {
  return {
    port: 8080,
    publicUrl: 'https://relay.example.test',
    cellUrl: 'https://relay.example.test',
    authIssuer: 'https://auth.example.test',
    authAudience: 'orca-relay',
    jwksUrl: 'https://auth.example.test/jwks',
    assignmentSigningKey: new Uint8Array(32),
    role: 'director',
    cellId: 'director',
    cells: [],
    adminAudience: 'https://relay.example.test/v1/admin/drain',
    deployServiceAccount: 'deploy@example.test',
    rehomeDirectorServiceAccount: 'relay-director@example.test',
    rehomeAudience: 'https://relay.example.test/v1/admin/host-drain',
    runtimeServiceAccount: 'relay-cell@example.test',
    adminJwksUrl: 'https://auth.example.test/jwks',
    databasePoolMax: 10,
    publicAssignmentsEnabled: true,
    publicAssignmentConcurrency: 2,
    publicAssignmentQueueMax: 128,
    publicAssignmentWaitMs: 4_000,
    publicResolveConcurrency: 1,
    publicResolveWaitMs: 5_000,
    publicAssignmentRetryAfterSeconds: 5,
    shadowSeatFeedCells: 'all',
    dataDir: './data'
  }
}
