import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { ORCHESTRATION_WORKER_LIST_METHOD } from './worker-list-method'
import { encodeWorkerListCursor } from './fleet/worker-list-cursor'
import { createWorkerListSnapshot } from './fleet/worker-list-snapshot-store'

let db: OrchestrationDb

function addActiveWorker(handle: string): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'work' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare(
      "UPDATE worker_dispatches SET state = 'ready', agent_terminal_handle = ? WHERE dispatch_id = ?"
    )
    .run(handle, dispatch.id)
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources
         (id, origin_dispatch_id, owner_dispatch_id, prior_owner_dispatch_ids, terminal_handle,
          ownership_state, release_state)
       VALUES (?, ?, ?, '[]', ?, 'owned', 'not_requested')`
    )
    .run(`res_${dispatch.id}`, dispatch.id, dispatch.id, handle)
  return dispatch.id
}

function makeRuntimeStub(): OrcaRuntimeService {
  const stub = {
    getOrchestrationDb: () => db,
    getOrchestrationFleetAgentStatusSnapshot: () => [],
    sleptAgentHandleForPane: () => undefined,
    getTerminalStatuses: () => [],
    listAgentTerminals: async () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workerList local path only accesses orchestration DB and fleet status helpers on runtime.
  return stub as unknown as OrcaRuntimeService
}

describe('orchestration.workerList reader offload and v3 snapshot pinning', () => {
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    db.close()
  })

  it('dispatches workerTerminalListPage through OrchestrationReaderClient and propagates error codes', async () => {
    const dispatchId = addActiveWorker('term_rpc_1')
    const runtime = makeRuntimeStub()
    const reader = orchestrationReader()
    const readSpy = vi.spyOn(reader, 'read')

    const page = await ORCHESTRATION_WORKER_LIST_METHOD.handler(
      { paginate: true, limit: 10 },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes handler directly with minimal runtime context.
      { runtime } as Parameters<typeof ORCHESTRATION_WORKER_LIST_METHOD.handler>[1]
    )

    expect(readSpy).toHaveBeenCalledTimes(1)
    expect(readSpy).toHaveBeenCalledWith(
      db,
      'workerTerminalListPage',
      expect.objectContaining({ mode: 'paged', limit: 10, needsInventory: true })
    )
    expect(page.workers.map((w) => w.dispatchId)).toEqual([dispatchId])
    expect(page.counts).toEqual({ active: 1 })
    expect(page.page.total).toBe(1)

    readSpy.mockResolvedValueOnce({
      kind: 'error',
      code: 'invalid_argument',
      message: 'unknown legacy cursor'
    })
    await expect(
      ORCHESTRATION_WORKER_LIST_METHOD.handler(
        { paginate: true, limit: 10, cursor: 'bad-cursor' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes handler directly with minimal runtime context.
        { runtime } as Parameters<typeof ORCHESTRATION_WORKER_LIST_METHOD.handler>[1]
      )
    ).rejects.toMatchObject({
      name: OrchestrationError.name,
      code: 'invalid_argument'
    })
  })

  it('pins v3 filtered snapshots before awaiting OrchestrationReaderClient so concurrent eviction cannot expire the page', async () => {
    const d1 = addActiveWorker('term_v3_1')
    const d2 = addActiveWorker('term_v3_2')
    const runtime = makeRuntimeStub()
    const snapshotId = createWorkerListSnapshot(runtime, {
      terminalState: 'active',
      databaseId: 10,
      dispatchIds: [d2, d1]
    })
    const cursor = encodeWorkerListCursor({
      version: 3,
      snapshot: { id: snapshotId },
      offset: 0
    })

    const reader = orchestrationReader()
    const originalRead = reader.read.bind(reader)
    vi.spyOn(reader, 'read').mockImplementation(async (connection, read, args) => {
      // Flood the 32-entry BoundedMap while the off-main read is in flight.
      for (let i = 0; i < 40; i += 1) {
        createWorkerListSnapshot(runtime, {
          terminalState: 'active',
          databaseId: 100 + i,
          dispatchIds: [d1]
        })
      }
      return await originalRead(connection, read, args)
    })

    const page = await ORCHESTRATION_WORKER_LIST_METHOD.handler(
      { paginate: true, limit: 1, terminalState: 'active', cursor },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes handler directly with minimal runtime context.
      { runtime } as Parameters<typeof ORCHESTRATION_WORKER_LIST_METHOD.handler>[1]
    )

    expect(page.workers.map((w) => w.dispatchId)).toEqual([d2])
    expect(page.page.total).toBe(2)
    expect(page.page.hasMore).toBe(true)
  })
})
