import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { remoteWorkerShow } from './remote-owned-reads'

const db = new OrchestrationDb(':memory:')
afterEach(() => db.close())

function insert(id: string, task: string, state: string, worktree: string): void {
  db.db
    .prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, worker_state, worktree_id)
       VALUES (?, 'conv', 'run', 'env', ?, ?, ?, ?)`
    )
    .run(id, task, state === 'ready' ? 'dispatched' : 'completed', state, worktree)
}

it('shows the Dispatch that continued a finished worker in its workspace', async () => {
  insert('ctx_old', 'task_a', 'succeeded', 'wt_1')
  insert('ctx_other', 'task_b', 'ready', 'wt_2')
  insert('ctx_new', 'task_c', 'ready', 'wt_1')
  const runtime = {
    getOrchestrationDb: () => db,
    resolveOrchestrationWorkerServer: () => Promise.reject(new Error('gone')),
    getPeerServerAnswerStatus: () => undefined
  }
  const read = async (id: string) => {
    const record = getRemoteDispatch(db, id)
    if (!record) {
      throw new Error(`missing ${id}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the reads remoteWorkerShow makes are stubbed.
    return await remoteWorkerShow(runtime as never, record)
  }
  const old = await read('ctx_old')
  expect(old.dispatch.followedBy).toBe('ctx_new')
  expect(old.observation.reason).toContain('ctx_new (ready)')
  expect((await read('ctx_new')).dispatch.followedBy).toBeNull()
})
