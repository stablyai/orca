import { afterEach, beforeEach, expect, it } from 'vitest'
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
    getOrchestrationDb: () => db,
    getOrchestrationFleetAgentStatusSnapshot: () => [],
    sleptAgentHandleForPane: () => undefined,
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
