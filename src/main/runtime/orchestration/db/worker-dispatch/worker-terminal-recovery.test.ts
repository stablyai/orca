import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import {
  observeTerminalWorkerExit,
  observeWorkerEnd
} from '../../workers/lifecycle/worker-exit-observation'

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
  const fresh = db.getDispatchContextById(dispatch.id)
  if (!fresh) {
    throw new Error(`Expected dispatch ${dispatch.id}`)
  }
  return { dispatch: fresh, dispatchId: dispatch.id, taskId: task.id }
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
    ['stale-epoch stopping (certified exit)', () => {}, true, true, 'worker:1', 'released'],
    ['stop_unknown (certified exit)', markStopUnknown, true, true, 'worker:1', 'released'],
    ['stop_unknown (uncertified exit)', markStopUnknown, true, false, 'worker:1', 'not_requested'],
    [
      'stop_unknown (mismatched incarnation)',
      markStopUnknown,
      true,
      true,
      'worker:2',
      'not_requested'
    ],
    ['stop_unknown (missing incarnation)', markStopUnknown, true, true, null, 'not_requested'],
    ['stop_unknown (process alive)', markStopUnknown, false, undefined, 'worker:1', 'not_requested']
  ] as const)(
    'settles live exit for %s without tripping the circuit breaker',
    (
      _label,
      enterPending,
      processExited,
      processDeathCertified,
      processIncarnation,
      expectedRelease
    ) => {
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
          ...(processDeathCertified !== undefined ? { processDeathCertified } : {}),
          processIncarnation,
          gone: { reason: 'exited', lastOutput: undefined },
          fence: processIncarnation ?? 'term_worker',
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
      expect(db.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
        release_state: expectedRelease,
        ownership_state: expectedRelease === 'released' ? 'released' : 'owned'
      })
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

  it('keeps same-epoch stopping pending on uncertified or mismatched exits until certified bound exit', () => {
    const { dispatch, dispatchId } = readyWorkerOnLastAttempt()
    db.beginWorkerStop(dispatchId, 'epoch_current')
    const fire = (processDeathCertified: boolean, processIncarnation: string | null) =>
      observeWorkerEnd(
        db,
        'epoch_current',
        dispatch,
        {
          error: 'worker process exited',
          options: { workerProcessExited: true },
          processExited: true,
          processDeathCertified,
          processIncarnation,
          gone: { reason: 'exited', lastOutput: undefined },
          fence: processIncarnation ?? 'term_worker',
          from: 'term_worker'
        },
        deps
      )

    fire(false, 'worker:1')
    fire(true, 'worker:2')
    expect(db.getWorkerDispatch(dispatchId)?.state).toBe('stopping')
    expect(db.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
      release_state: 'not_requested',
      ownership_state: 'owned'
    })

    fire(true, 'worker:1')
    expect(db.getWorkerDispatch(dispatchId)?.state).toBe('stopped')
    expect(db.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
      release_state: 'released',
      ownership_state: 'released'
    })
  })

  it('defers release on uncertified observeTerminalWorkerExit until a later certified exit', () => {
    const { dispatchId } = readyWorkerOnLastAttempt()
    db.beginWorkerStop(dispatchId, 'epoch_before_restart')
    markStopUnknown(dispatchId)
    const exit = (processDeathCertified: boolean) => ({
      handle: 'term_worker',
      paneKey: 'tab_worker:leaf_worker',
      processIncarnation: 'worker:1',
      error: 'worker process exited',
      options: { workerProcessExited: true },
      processExited: true,
      processDeathCertified,
      gone: { reason: 'exited' as const, lastOutput: undefined }
    })

    expect(observeTerminalWorkerExit(db, 'epoch_after_restart', exit(false), deps)).toBe(true)
    expect(db.getWorkerDispatch(dispatchId)?.state).toBe('stopped')
    expect(db.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
      release_state: 'not_requested',
      ownership_state: 'owned'
    })

    expect(observeTerminalWorkerExit(db, 'epoch_after_restart', exit(true), deps)).toBe(false)
    expect(db.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
      release_state: 'released',
      ownership_state: 'released'
    })
  })
})
