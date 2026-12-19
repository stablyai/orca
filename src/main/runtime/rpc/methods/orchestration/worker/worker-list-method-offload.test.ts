import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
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

describe('orchestration.workerList v3 snapshot pinning across the reader await', () => {
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    db.close()
  })

  it('pins v3 filtered snapshots before awaiting OrchestrationReaderClient so concurrent eviction cannot expire the page', async () => {
    const d1 = addActiveWorker('term_v3_1')
    const d2 = addActiveWorker('term_v3_2')
    const runtime = makeRuntimeStub()
    const snapshotId = createWorkerListSnapshot(runtime, {
      terminalState: 'active',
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

describe('orchestration.workerList live membership', () => {
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })

  afterEach(() => {
    db.close()
  })

  it('keeps only the live membership from the first page as Tasks settle and dispatches start', async () => {
    const runtime = makeRuntimeStub()
    const run = 'run_legacy_local'
    const newer = 'disp_live_newer'
    const older = 'disp_live_older'
    const args = { run, live: true, limit: 1 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: use the same minimal runtime as the reader pinning fixture.
    const context = { runtime } as Parameters<typeof ORCHESTRATION_WORKER_LIST_METHOD.handler>[1]
    const list = (params: Parameters<typeof ORCHESTRATION_WORKER_LIST_METHOD.handler>[0]) =>
      ORCHESTRATION_WORKER_LIST_METHOD.handler(params, context)
    db.db.exec(`
      INSERT INTO tasks (id, run_id, spec, status) VALUES
        ('task_older', '${run}', 'older', 'dispatched'),
        ('task_newer', '${run}', 'newer', 'dispatched'),
        ('task_settled', '${run}', 'settled', 'completed');
      INSERT INTO dispatch_contexts (id, task_id, run_id, status, assignee_handle) VALUES
        ('${older}', 'task_older', '${run}', 'pending', NULL),
        ('${newer}', 'task_newer', '${run}', 'dispatched', 'term_retained'),
        ('disp_settled', 'task_settled', '${run}', 'completed', 'term_retained_settled'),
        ('disp_retry_predecessor', 'task_newer', '${run}', 'failed', NULL);
    `)

    const first = await list(args)
    expect(first).toMatchObject({
      live: true,
      workers: [{ dispatchId: newer, terminalState: 'retained' }],
      page: { total: 2, hasMore: true },
      counts: { retained: 1 }
    })
    const cursor = first.page.nextCursor!
    db.updateTaskStatus('task_older', 'completed')
    db.db.exec(`
      INSERT INTO tasks (id, run_id, spec, status) VALUES
        ('task_new', '${run}', 'new', 'dispatched');
      INSERT INTO dispatch_contexts (id, task_id, run_id, status) VALUES
        ('disp_live_new', 'task_new', '${run}', 'dispatched');
    `)
    const second = await list({ ...args, cursor })
    expect(second).toMatchObject({
      workers: [{ dispatchId: older, dispatchStatus: 'completed' }],
      page: { total: 2, hasMore: false, nextCursor: null },
      counts: { retained: 1 }
    })
    await expect(list({ run, cursor })).rejects.toMatchObject({ code: 'invalid_argument' })
    await expect(list({ ...args, run: 'run_other', cursor })).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(list({ ...args, terminalState: 'retained', cursor })).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  })
})
