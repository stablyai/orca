import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { observeTerminalWorkerExit } from '../../workers/lifecycle/worker-exit-observation'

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
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: 'term_worker',
    paneKey: 'tab_worker:leaf_worker',
    processIncarnation: 'worker:1',
    worktreeId: 'wt_1',
    effects: [],
    setupState: 'ready',
    terminalOwnership: 'created'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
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

describe('observeTerminalWorkerExit', () => {
  const workerExits = (processExited: boolean, processDeathCertified: boolean): boolean =>
    observeTerminalWorkerExit(
      db,
      'epoch_after_restart',
      {
        handle: 'term_worker',
        paneKey: 'tab_worker:leaf_worker',
        processIncarnation: 'worker:1',
        error: 'worker process exited',
        options: { workerProcessExited: true },
        processExited,
        processDeathCertified,
        gone: { reason: 'exited', lastOutput: undefined }
      },
      { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    )

  it.each([
    { pending: 'stopping', exit: 'certified', release: 'released' },
    { pending: 'stop_unknown', exit: 'certified', release: 'released' },
    { pending: 'stop_unknown', exit: 'uncertified', release: 'not_requested' },
    { pending: 'stop_unknown', exit: 'agent only', release: 'not_requested' }
  ])(
    'settles a $pending worker as a stop on a live exit ($exit), its terminal $release',
    ({ pending, exit, release }) => {
      const { dispatchId, taskId } = readyWorkerOnLastAttempt()
      db.workerStops.beginWorkerStop(dispatchId, 'epoch_before_restart')
      if (pending === 'stop_unknown') {
        db.workerStops.markWorkerStopUnknown(dispatchId, 'The stop outcome was not observed.')
      }

      workerExits(exit !== 'agent only', exit === 'certified')

      expect(db.workerDispatches.getWorkerDispatch(dispatchId)).toMatchObject({
        state: 'stopped',
        last_error: null
      })
      expect(db.dispatches.getDispatchContextById(dispatchId)).toMatchObject({
        status: 'failed',
        failure_count: 2,
        last_failure: 'stopped'
      })
      expect(db.tasks.getTask(taskId)?.status).toBe('blocked')
      const releaseState = () =>
        db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state
      expect(releaseState()).toBe(release)

      workerExits(true, true)
      expect(releaseState()).toBe('released')
    }
  )
})
