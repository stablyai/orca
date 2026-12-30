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
      expect(db.tasks.getTask(taskId)).toMatchObject({ status: 'failed', result: 'cancelled' })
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
  const workerExits = (
    processExited: boolean,
    processDeathCertified: boolean,
    processIncarnation = 'worker:1'
  ): boolean =>
    observeTerminalWorkerExit(
      db,
      'epoch_after_restart',
      {
        handle: 'term_worker',
        paneKey: 'tab_worker:leaf_worker',
        processIncarnation,
        error: 'worker process exited',
        options: { workerProcessExited: true },
        processExited,
        processDeathCertified,
        gone: { reason: 'exited', lastOutput: undefined }
      },
      { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    )

  const stopEarlierRuntimesWorker = (pending: string) => {
    const worker = readyWorkerOnLastAttempt()
    db.workerStops.beginWorkerStop(worker.dispatchId, 'epoch_before_restart')
    if (pending === 'stop_unknown') {
      db.workerStops.markWorkerStopUnknown(worker.dispatchId, 'The stop outcome was not observed.')
    }
    return worker
  }

  it.each(['stopping', 'stop_unknown'])(
    'settles a %s worker as a stop once its process is certified dead, releasing its terminal',
    (pending) => {
      const { dispatchId, taskId } = stopEarlierRuntimesWorker(pending)

      workerExits(true, true)

      expect(db.workerDispatches.getWorkerDispatch(dispatchId)).toMatchObject({
        state: 'stopped',
        last_error: null
      })
      expect(db.dispatches.getDispatchContextById(dispatchId)).toMatchObject({
        status: 'failed',
        failure_count: 2,
        last_failure: 'stopped'
      })
      expect(db.tasks.getTask(taskId)).toMatchObject({ status: 'failed', result: 'cancelled' })
      expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe(
        'released'
      )
    }
  )

  it.each([
    { end: 'an uncertified exit', processExited: true, certified: false },
    { end: 'an agent that left its pane open', processExited: false, certified: false },
    { end: "another process's death", processExited: true, certified: true, process: 'worker:2' }
  ])(
    'keeps the terminal of a stop_unknown worker releasable after $end',
    ({ processExited, certified, process }) => {
      const { dispatchId, taskId } = stopEarlierRuntimesWorker('stop_unknown')

      workerExits(processExited, certified, process)

      expect(db.tasks.getTask(taskId)).toMatchObject({ status: 'failed', result: 'cancelled' })
      expect(db.workerDispatches.getWorkerDispatch(dispatchId)).toMatchObject({
        state: 'failed',
        last_error: 'worker process exited'
      })
      expect(db.terminalReleases.requestWorkerTerminalRelease(dispatchId).disposition).toBe(
        'requested'
      )
    }
  )
})

describe('the Task of a worker that ended', () => {
  const taskOf = (taskId: string) => db.tasks.getTask(taskId)
  const closed = { workerProcessExited: true, terminationReason: 'operator_close' }

  it('stays open for a last result until its stop is proven', () => {
    const { dispatchId, taskId } = readyWorkerOnLastAttempt()
    db.workerStops.beginWorkerStop(dispatchId, 'epoch')
    db.workerStops.markWorkerStopUnknown(dispatchId, 'The stop outcome was not observed.')
    expect(taskOf(taskId)?.status).toBe('blocked')

    expect(
      db.workerReports.settleWorkerReport({
        taskId,
        dispatchId,
        outcome: 'succeeded',
        result: 'finished just before the stop'
      })
    ).toMatchObject({ action: 'settled' })
    expect(taskOf(taskId)).toMatchObject({
      status: 'completed',
      result: 'finished just before the stop'
    })
  })

  it.each(['stopped', 'abandoned', 'closed'])('is cancelled once it is %s', (end) => {
    const { dispatchId, taskId } = readyWorkerOnLastAttempt()
    db.db.exec('UPDATE dispatch_contexts SET failure_count = 0')
    if (end === 'stopped') {
      db.workerStops.beginWorkerStop(dispatchId, 'epoch')
      db.workerStops.settleWorkerStop(dispatchId)
    } else if (end === 'abandoned') {
      db.workerAbandonment.abandonWorkerDispatch(dispatchId, 'epoch')
    } else {
      db.dispatchCompletion.failDispatch(dispatchId, 'closed', closed)
    }
    expect(taskOf(taskId)).toMatchObject({
      status: 'failed',
      result: 'cancelled',
      completed_at: expect.any(String)
    })
  })

  it('stays ready to start again after a crash', () => {
    const { dispatchId, taskId } = readyWorkerOnLastAttempt()
    db.db.exec('UPDATE dispatch_contexts SET failure_count = 0')
    db.dispatchCompletion.failDispatch(dispatchId, 'crashed', {
      workerProcessExited: true,
      terminationReason: 'exited'
    })
    expect(taskOf(taskId)?.status).toBe('ready')
  })
})
