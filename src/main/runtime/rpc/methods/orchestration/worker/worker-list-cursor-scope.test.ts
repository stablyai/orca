import { afterEach, beforeEach, expect, it } from 'vitest'
import { readWorkerTerminalListPage } from '../../../../orchestration/db/worker-terminal/worker-terminal-list-page-read'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { ORCHESTRATION_WORKER_LIST_METHOD } from './worker-list-method'

let db: OrchestrationDb

function addActiveWorker(handle: string, worktreeId: string): string {
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'work' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare(
      "UPDATE worker_dispatches SET state = 'ready', agent_terminal_handle = ?, worktree_id = ? WHERE dispatch_id = ?"
    )
    .run(handle, worktreeId, dispatch.id)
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
    parts: {
      orchestration: {
        getOrchestrationDb: () => db,
        getOrchestrationFleetAgentStatusSnapshot: () => []
      },
      resume: { sleptAgentHandleForPane: () => undefined }
    },
    getTerminalStatuses: () => [],
    listAgentTerminals: async () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workerList local path only accesses orchestration DB and fleet status helpers on runtime.
  return stub as unknown as OrcaRuntimeService
}

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})

afterEach(() => {
  db.close()
})

it('rejects a worker-list cursor reused with a different workspace and keeps same-scope continuation', async () => {
  const b1 = addActiveWorker('term_b1', 'wt-b')
  addActiveWorker('term_a2', 'wt-a')
  const b3 = addActiveWorker('term_b3', 'wt-b')
  const runtime = makeRuntimeStub()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes handler directly with minimal runtime context.
  const context = { runtime } as Parameters<typeof ORCHESTRATION_WORKER_LIST_METHOD.handler>[1]

  const first = await ORCHESTRATION_WORKER_LIST_METHOD.handler(
    { paginate: true, limit: 2 },
    context
  )
  expect(first.workers.map((worker) => worker.dispatchId)).toEqual([b3, expect.any(String)])
  expect(first.page.nextCursor).toEqual(expect.any(String))

  await expect(
    ORCHESTRATION_WORKER_LIST_METHOD.handler(
      { paginate: true, limit: 2, worktreeId: 'wt-b', cursor: first.page.nextCursor ?? undefined },
      context
    )
  ).rejects.toMatchObject({
    code: 'invalid_argument',
    message:
      'A worker-list cursor must be reused with the same Run, workspace, and terminal-state filter.'
  })

  const continued = await ORCHESTRATION_WORKER_LIST_METHOD.handler(
    { paginate: true, limit: 2, cursor: first.page.nextCursor ?? undefined },
    context
  )
  expect(continued.workers.map((worker) => worker.dispatchId)).toEqual([b1])
})

it('refuses irretrievable paired rows only for workspace-scoped inventories', async () => {
  const insert = db.db.prepare(
    `INSERT INTO remote_dispatches
       (dispatch_id, conversation_id, run_id, environment_id, task_id, worktree_id)
     VALUES (?, 'conversation', 'run', 'server', ?, 'wt-b')`
  )
  insert.run('remote1', 'task1')
  insert.run('remote2', 'task2')
  const runtime = makeRuntimeStub()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workerList only reads the runtime from this context.
  const context = { runtime } as Parameters<typeof ORCHESTRATION_WORKER_LIST_METHOD.handler>[1]
  const list = ORCHESTRATION_WORKER_LIST_METHOD.handler
  const unfiltered = await list({ paginate: true, limit: 1 }, context)
  expect(unfiltered.page.total).toBe(2)
  expect(unfiltered.workers.map((row) => row.dispatchId)).toEqual(['remote2'])
  await expect(
    list({ paginate: true, limit: 1, worktreeId: 'wt-b' }, context)
  ).rejects.toMatchObject({
    code: 'worker_inventory_incomplete'
  })
  const complete = await list({ paginate: true, limit: 2, worktreeId: 'wt-b' }, context)
  expect(complete.workers.map((row) => row.dispatchId)).toEqual(['remote2', 'remote1'])
})

it('counts all workspace rows in the same reader snapshot before cursor paging', async () => {
  const firstId = addActiveWorker('term_b1', 'wt-b')
  addActiveWorker('term_a', 'wt-a')
  const lastId = addActiveWorker('term_b2', 'wt-b')
  const read = readWorkerTerminalListPage(db, {
    mode: 'paged',
    worktreeId: 'wt-b',
    limit: 1,
    maxSnapshotRows: 10,
    hasCursor: false,
    needsInventory: true
  })
  expect(read).toMatchObject({ kind: 'ok', inventory: { total: 2, counts: { active: 2 } } })
  const runtime = makeRuntimeStub()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workerList only reads the runtime from this context.
  const context = { runtime } as Parameters<typeof ORCHESTRATION_WORKER_LIST_METHOD.handler>[1]
  const list = ORCHESTRATION_WORKER_LIST_METHOD.handler
  const params = { paginate: true, limit: 1, worktreeId: 'wt-b' }
  const page = await list(params, context)
  expect(page.workers.map((row) => row.dispatchId)).toEqual([lastId])
  expect(page.page.nextCursor).toEqual(expect.any(String))
  addActiveWorker('term_b3', 'wt-b')
  const next = await list({ ...params, cursor: page.page.nextCursor ?? undefined }, context)
  expect(next.workers.map((row) => row.dispatchId)).toEqual([firstId])
  expect(next.page.total).toBe(2)
  expect(next.counts).toEqual({ active: 2 })
})
