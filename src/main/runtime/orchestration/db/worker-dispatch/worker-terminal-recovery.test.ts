import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'

let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  db.close()
})

/** A ready worker on its third attempt, so one more counted failure breaks the circuit. */
function readyWorkerOnLastAttempt(): { dispatchId: string; taskId: string } {
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Verify journal writes' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
    .run(dispatch.id)
  db.db.prepare('UPDATE dispatch_contexts SET failure_count = 2 WHERE id = ?').run(dispatch.id)
  return { dispatchId: dispatch.id, taskId: task.id }
}

describe('reconcileMissingWorkerTerminal', () => {
  it.each(['stopping', 'stop_unknown'] as const)(
    'settles a %s worker as a stop that the Task can retry from',
    (pending) => {
      const { dispatchId, taskId } = readyWorkerOnLastAttempt()
      db.workerStops.beginWorkerStop(dispatchId, 'epoch_before_restart')
      if (pending === 'stop_unknown') {
        db.workerStops.markWorkerStopUnknown(dispatchId, 'The stop outcome was not observed.')
      }

      db.terminalRecovery.reconcileMissingWorkerTerminal(dispatchId, 'The worker terminal is gone.')

      expect(db.workerDispatches.getWorkerDispatch(dispatchId)?.state).toBe('stopped')
      expect(db.dispatches.getDispatchContextById(dispatchId)).toMatchObject({
        status: 'failed',
        failure_count: 2,
        last_failure: 'stopped'
      })
      expect(db.tasks.getTask(taskId)?.status).toBe('blocked')
      const retry = db.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 10,
        taskId,
        retryOf: dispatchId,
        startOptions: { agent: 'codex' }
      })
      expect(retry.dispatch.failure_count).toBe(2)
    }
  )
})
