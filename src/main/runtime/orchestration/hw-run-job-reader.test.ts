import { expect, it } from 'vitest'
import { OrchestrationDb } from './db/orchestration-db'
import { readHwRunJob } from './hw-run-job-reader'
import { reconcileLifecycleMessage } from './workers/lifecycle/lifecycle-reconciliation'

it('only projects an accepted native report for the exact worker attempt', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'test',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'test' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 2,
      taskId: task.id,
      startOptions: {}
    })
    const paneKey = 'tab_worker:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey,
      processIncarnation: 'worker:1',
      worktreeId: 'repo::worktree',
      setupState: 'not_applicable',
      effects: []
    })
    db.markWorkerDispatchReady(dispatch.id)
    const receipt = { runId: run.id, taskId: task.id, dispatchId: dispatch.id }
    expect(readHwRunJob(db, 'status', receipt)).toMatchObject({
      state: 'ready',
      dispatch_status: 'dispatched'
    })
    expect(readHwRunJob(db, 'result', receipt)).toEqual({ state: 'not_reported' })
    const message = db.insertMessage({
      from: 'term_worker',
      to: `run:${run.id}`,
      runId: run.id,
      senderPaneKey: paneKey,
      subject: 'done',
      body: `\u001b${'a'.repeat(3499)}я`,
      type: 'worker_done',
      payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' })
    })
    expect(reconcileLifecycleMessage(db, message).action).toBe('completed')
    expect(readHwRunJob(db, 'result', receipt)).toEqual({
      state: 'worker_reported',
      outcome: 'succeeded',
      result_text: 'a'.repeat(3499),
      result_truncated: 'true'
    })
    expect(() => readHwRunJob(db, 'result', { ...receipt, runId: 'another_run' })).toThrow(
      'HW-run receipt does not identify a native worker.'
    )
    db.db.prepare('DELETE FROM attempt_observation_facts WHERE dispatch_id = ?').run(dispatch.id)
    expect(readHwRunJob(db, 'result', receipt)).toEqual({ state: 'not_reported' })
  } finally {
    db.close()
  }
})
