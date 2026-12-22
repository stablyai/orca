import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { observeWorkerEnd } from '../../workers/lifecycle/worker-exit-observation'

let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  db.close()
})

/** A ready worker on its third attempt, so one more counted failure breaks the circuit. */
function readyWorkerOnLastAttempt() {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'Verify journal writes' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: 'term_worker',
    paneKey: 'tab_worker:leaf_worker',
    processIncarnation: 'worker:1',
    worktreeId: 'wt_1',
    effects: [],
    setupState: 'ready',
    terminalOwnership: 'created'
  })
  db.markWorkerDispatchReady(dispatch.id)
  db.db.prepare('UPDATE dispatch_contexts SET failure_count = 2 WHERE id = ?').run(dispatch.id)
  return { dispatch, dispatchId: dispatch.id, taskId: task.id }
}

describe('reconcileMissingWorkerTerminal', () => {
  it.each(['stopping', 'stop_unknown'] as const)(
    'settles a %s worker as a stop that the Task can retry from',
    (pending) => {
      const { dispatchId, taskId } = readyWorkerOnLastAttempt()
      db.beginWorkerStop(dispatchId, 'epoch_before_restart')
      if (pending === 'stop_unknown') {
        db.markWorkerStopUnknown(dispatchId, 'The stop outcome was not observed.')
      }

      db.reconcileMissingWorkerTerminal(dispatchId, 'The worker terminal is gone.')

      expect(db.getWorkerDispatch(dispatchId)?.state).toBe('stopped')
      expect(db.getDispatchContextById(dispatchId)).toMatchObject({
        status: 'failed',
        failure_count: 2,
        last_failure: 'stopped'
      })
      expect(db.getTask(taskId)?.status).toBe('blocked')
      const retry = db.createStartingWorkerDispatch({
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

describe('observeWorkerEnd', () => {
  const deps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
  const markStopUnknown = (id: string): void => {
    db.markWorkerStopUnknown(id, 'The stop outcome was not observed.')
  }

  it.each([
    ['stale-epoch stopping (process exited)', () => {}, true, 'released'],
    ['stop_unknown (process exited)', markStopUnknown, true, 'released'],
    ['stop_unknown (process alive)', markStopUnknown, false, 'not_requested']
  ] as const)(
    'settles live exit for %s without tripping the circuit breaker',
    (_label, enterPending, processExited, expectedRelease) => {
      const { dispatch, dispatchId, taskId } = readyWorkerOnLastAttempt()
      db.beginWorkerStop(dispatchId, 'epoch_before_restart')
      enterPending(dispatchId)

      observeWorkerEnd(
        db,
        'epoch_after_restart',
        dispatch,
        {
          error: 'worker process exited',
          options: { workerProcessExited: true },
          processExited,
          gone: { reason: 'exited', lastOutput: undefined },
          fence: 'worker:1',
          from: 'term_worker'
        },
        deps
      )

      expect(db.getWorkerDispatch(dispatchId)).toMatchObject({ state: 'stopped', last_error: null })
      expect(db.getDispatchContextById(dispatchId)).toMatchObject({
        status: 'failed',
        failure_count: 2,
        last_failure: 'stopped'
      })
      expect(db.getTask(taskId)?.status).toBe('blocked')
      expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe(expectedRelease)
      const retry = db.createStartingWorkerDispatch({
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
