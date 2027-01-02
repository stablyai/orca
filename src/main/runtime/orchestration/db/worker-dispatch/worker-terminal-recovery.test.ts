import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { observeTerminalWorkerExit } from '../../workers/lifecycle/worker-exit-observation'
import { setWorkerStopTurnProven } from './worker-stop-turn-proof'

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

  it('names the reason Orca saved for the stop it proves, and forgets it', () => {
    const { dispatchId } = readyWorkerOnLastAttempt()
    db.workerStops.beginWorkerStop(dispatchId, 'epoch_before_restart')
    db.workerStops.namePendingWorkerStop(dispatchId, 'usage_kill_switch:max_tokens')

    db.terminalRecovery.reconcileMissingWorkerTerminal(dispatchId, 'The worker terminal is gone.')

    const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
    expect(worker).toMatchObject({ state: 'stopped', last_error: 'usage_kill_switch:max_tokens' })
    expect(JSON.parse(worker!.start_options)).toEqual({ agent: 'codex' })
  })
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
      expect(db.tasks.getTask(taskId)?.status).toBe('blocked')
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
      const { dispatchId } = stopEarlierRuntimesWorker('stop_unknown')

      workerExits(processExited, certified, process)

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

describe('beginWorkerStop from stop_unknown', () => {
  it('retries from stop_unknown, preserves unproven-turn stage, and keeps settled stops settled', () => {
    const { dispatchId } = readyWorkerOnLastAttempt()
    db.workerStops.beginWorkerStop(dispatchId, 'epoch_1')
    db.workerStops.markWorkerStopUnknown(dispatchId, 'daemon silent')

    // A second stop moves back to stopping and can fall back to stop_unknown again.
    expect(db.workerStops.beginWorkerStop(dispatchId, 'epoch_1')).toMatchObject({
      disposition: 'stopping',
      worker: { state: 'stopping', stage: 'stop_requested' }
    })
    db.workerStops.markWorkerStopUnknown(dispatchId, 'still silent')

    // A third stop settles to stopped; a later stop sees already_settled.
    expect(db.workerStops.beginWorkerStop(dispatchId, 'epoch_1').disposition).toBe('stopping')
    db.workerStops.settleWorkerStop(dispatchId)
    expect(db.workerStops.beginWorkerStop(dispatchId, 'epoch_1')).toMatchObject({
      disposition: 'already_settled',
      worker: { state: 'stopped' }
    })

    // Retrying an unproven-turn worker keeps its unproven-turn stage intact.
    const unproven = readyWorkerOnLastAttempt().dispatchId
    db.workerStops.beginWorkerStop(unproven, 'epoch_1')
    setWorkerStopTurnProven(db, unproven, false)
    db.workerStops.markWorkerStopUnknown(unproven, 'turn unproven')
    expect(db.workerStops.beginWorkerStop(unproven, 'epoch_1')).toMatchObject({
      disposition: 'stopping',
      worker: { state: 'stopping', stage: 'agent_turn_unproven' }
    })
  })
})
