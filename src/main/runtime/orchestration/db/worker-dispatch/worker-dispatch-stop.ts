import { OrchestrationStore } from '../orchestration-store'
import { isStopStrandedByAnotherRuntime, isWorkerStoppable } from './worker-awaiting-agent-stage'
import type { DispatchContextRow, WorkerDispatchRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import {
  releaseContextOnlyDispatch,
  type ContextOnlyDispatchReleaseResult
} from '../../workers/lifecycle/context-only-dispatch-release'
import { isEquivalentPaneKey } from '../pane-key-match'
import { refuseStopWhileKeptOpen } from '../worker-terminal/worker-terminal-user-keep'
import {
  forgetPendingStopReason,
  readPendingStopReason,
  withPendingStopReason
} from './pending-stop-reason'
import type { StoppedAgentEnd } from './worker-stop-turn-proof'
import { TURN_UNPROVEN_STAGE, isFencedByStop, isStopTurnUnproven } from './worker-stop-turn-proof'
import { reconcileTaskAfterDispatchInterruption } from '../dispatch-context/task-dispatch-reconciliation'
import { markUnreadFollowUpMail } from '../dispatch-context/worker-follow-up-lineage'
import { releaseExitedWorkerTerminalInTransaction } from '../worker-terminal/worker-terminal-release'
import {
  beginLifecycleWriteTransaction,
  commitLifecycleWriteTransaction,
  rollbackLifecycleWriteTransaction,
  transitionLifecycleWithDb
} from '../lifecycle-transition'

export class WorkerStopStore extends OrchestrationStore {
  /** Names the stop its caller just began, e.g. the usage kill-switch; the row shows it once that stop is proven. */
  namePendingWorkerStop(dispatchId: string, reason: string): void {
    const state = this.orchestration.workerDispatches.getWorkerDispatch(dispatchId)?.state
    if (state === 'stopping' || state === 'stop_unknown') {
      this.orchestration.workerDispatches.mergeWorkerStartOptions(dispatchId, (startOptions) =>
        withPendingStopReason(startOptions, reason)
      )
    }
  }

  isDispatchProcessCurrent(params: {
    dispatchId: string
    paneKey: string | null
    processIncarnation: string | null
  }): boolean {
    const dispatch = this.orchestration.dispatches.getDispatchContextById(params.dispatchId)
    return Boolean(
      dispatch?.assignee_pane_key &&
      params.paneKey &&
      isEquivalentPaneKey(dispatch.assignee_pane_key, params.paneKey) &&
      dispatch.process_incarnation &&
      params.processIncarnation === dispatch.process_incarnation
    )
  }

  /** worker-stop fenced this Dispatch: it starts no helper, and a helper it was starting stops when that start ends. */
  isWorkerStopRequested(dispatchId: string): boolean {
    return isFencedByStop(
      this.orchestration.workerDispatches.getWorkerDispatch(dispatchId) ??
        this.orchestration.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
    )
  }

  /** Every Dispatch this one started as its helper, oldest first. */
  listHelperDispatchIds(creatorDispatchId: string): string[] {
    return this.db
      .prepare('SELECT id FROM dispatch_contexts WHERE creator_dispatch_id = ? ORDER BY rowid')
      .all(creatorDispatchId)
      .map((row) => String(row.id))
  }

  beginWorkerStop(
    dispatchId: string,
    runtimeEpoch: string
  ):
    | { disposition: 'stopping'; worker: WorkerDispatchRow; dispatch: DispatchContextRow }
    | { disposition: 'already_settled'; worker: WorkerDispatchRow; dispatch: DispatchContextRow }
    | ({ disposition: 'context_only' } & ContextOnlyDispatchReleaseResult) {
    return this.notifyCrewAfter('beginWorkerStop', dispatchId, () => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const dispatch = this.orchestration.dispatches.getDispatchContextById(dispatchId)
        const worker = this.orchestration.workerDispatches.getWorkerDispatch(dispatchId)
        if (!dispatch) {
          throw new OrchestrationError(
            'dispatch_not_found',
            `Dispatch ${dispatchId} was not found.`
          )
        }
        if (!worker) {
          const released = releaseContextOnlyDispatch(this.db, dispatch, 'stopped')
          if (!released.alreadySettled) {
            this.orchestration.questions.closeQuestionsForDispatch(dispatchId)
          }
          this.db.exec('COMMIT')
          return { disposition: 'context_only', ...released }
        }
        if (['succeeded', 'failed', 'stopped', 'abandoned'].includes(worker.state)) {
          this.db.exec('COMMIT')
          return { disposition: 'already_settled', worker, dispatch }
        }
        refuseStopWhileKeptOpen(this.orchestration, dispatchId)
        // A different runtime epoch may retry a stranded stop; this epoch must preserve its in-flight stopping verdict for the exit event.
        if (
          !isWorkerStoppable(worker) &&
          worker.state !== 'stop_unknown' &&
          !isStopStrandedByAnotherRuntime(worker, runtimeEpoch)
        ) {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Dispatch ${dispatchId} cannot stop from ${worker.state}.`
          )
        }
        const retriesOwnStop =
          worker.state === 'stop_unknown' && readPendingStopReason(worker.start_options) !== null
        transitionLifecycleWithDb(this.db, {
          entity: 'worker',
          id: dispatchId,
          from: worker.state,
          to: 'stopping',
          projection: {
            stage: isStopTurnUnproven(worker) ? worker.stage : 'stop_requested',
            runtime_epoch: runtimeEpoch,
            // An earlier stop's reason never names this one, unless this one retries it.
            ...(retriesOwnStop ? {} : forgetPendingStopReason(worker.start_options)),
            updated_at: new Date().toISOString()
          }
        })
        transitionLifecycleWithDb(this.db, {
          entity: 'dispatch',
          id: dispatchId,
          from: dispatch.status,
          to: dispatch.status,
          projection: {
            capability_revoked_at: dispatch.capability_revoked_at ?? new Date().toISOString()
          }
        })
        reconcileTaskAfterDispatchInterruption(this.orchestration, dispatch.task_id, dispatchId)
        this.orchestration.questions.closeQuestionsForDispatch(dispatchId)
        this.db.exec('COMMIT')
        return {
          disposition: 'stopping',
          worker: this.orchestration.workerDispatches.getWorkerDispatch(dispatchId)!,
          dispatch: this.orchestration.dispatches.getDispatchContextById(dispatchId)!
        }
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    })
  }

  /** Settles a stop whose agent is proven gone; one whose turn may run on is abandoned, never stopped. */
  settleWorkerStop(dispatchId: string, end?: StoppedAgentEnd) {
    return this.notifyCrewAfter('settleWorkerStop', dispatchId, () => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const worker = this.orchestration.workerDispatches.getWorkerDispatch(dispatchId)
        const dispatch = this.orchestration.dispatches.getDispatchContextById(dispatchId)
        if (!worker || !dispatch || !['stopping', 'stop_unknown'].includes(worker.state)) {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Dispatch ${dispatchId} is not stopping.`
          )
        }
        const unproven = isStopTurnUnproven(worker)
        transitionLifecycleWithDb(this.db, {
          entity: 'worker',
          id: dispatchId,
          from: worker.state,
          to: unproven ? 'abandoned' : 'stopped',
          projection: {
            ...(unproven ? {} : { stage: 'process_stopped' }),
            last_error:
              (unproven ? end?.error : readPendingStopReason(worker.start_options)) ?? null,
            ...forgetPendingStopReason(worker.start_options),
            updated_at: new Date().toISOString()
          }
        })
        if (['pending', 'dispatched'].includes(dispatch.status)) {
          transitionLifecycleWithDb(this.db, {
            entity: 'dispatch',
            id: dispatchId,
            from: dispatch.status,
            to: 'failed',
            projection: { completed_at: new Date().toISOString(), last_failure: 'stopped' }
          })
        }
        reconcileTaskAfterDispatchInterruption(this.orchestration, dispatch.task_id, dispatchId)
        // Move helper mail received while the creator was stopping.
        this.orchestration.questions.closeQuestionsForDispatch(dispatchId)
        // Mail it never read stays for the next send, as a report would keep it.
        markUnreadFollowUpMail(this.orchestration, dispatchId)
        // An exited process no longer pins the Run; an agent that quit left its pane open.
        if (end?.processExited !== false) {
          releaseExitedWorkerTerminalInTransaction(this.orchestration, dispatchId)
        }
        this.db.exec('COMMIT')
        return this.orchestration.workerDispatches.getWorkerDispatch(dispatchId)!
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    })
  }

  reconcileFederatedWorkerStop(
    dispatchId: string,
    unprovenTurn?: { reason: string | null }
  ): WorkerDispatchRow {
    const transaction = beginLifecycleWriteTransaction(this.db, 'federated_worker_stop_reconcile')
    try {
      const worker = this.orchestration.workerDispatches.getWorkerDispatch(dispatchId)
      const dispatch = this.orchestration.dispatches.getDispatchContextById(dispatchId)
      if (
        !worker ||
        !dispatch ||
        !this.orchestration.federatedDispatches.getFederatedDispatch(dispatchId)
      ) {
        throw new OrchestrationError(
          'dispatch_not_found',
          `Federated Dispatch ${dispatchId} was not found.`
        )
      }
      if (worker.state === 'stopped') {
        commitLifecycleWriteTransaction(this.db, transaction)
        return worker
      }
      if (!['stopping', 'stop_unknown'].includes(worker.state)) {
        throw new OrchestrationError(
          'dispatch_inactive',
          `Federated Dispatch ${dispatchId} cannot reconcile stop from ${worker.state}.`
        )
      }
      transitionLifecycleWithDb(this.db, {
        entity: 'worker',
        id: dispatchId,
        from: worker.state,
        to: unprovenTurn ? 'abandoned' : 'stopped',
        projection: {
          stage: unprovenTurn ? TURN_UNPROVEN_STAGE : 'process_stopped',
          last_error: unprovenTurn?.reason ?? null,
          updated_at: new Date().toISOString()
        }
      })
      if (['pending', 'dispatched'].includes(dispatch.status)) {
        transitionLifecycleWithDb(this.db, {
          entity: 'dispatch',
          id: dispatchId,
          from: dispatch.status,
          to: 'failed',
          projection: {
            completed_at: dispatch.completed_at ?? new Date().toISOString(),
            last_failure: 'stopped'
          }
        })
      }
      reconcileTaskAfterDispatchInterruption(this.orchestration, dispatch.task_id, dispatchId)
      this.orchestration.questions.closeQuestionsForDispatch(dispatchId)
      commitLifecycleWriteTransaction(this.db, transaction)
      return this.orchestration.workerDispatches.getWorkerDispatch(dispatchId)!
    } catch (error) {
      rollbackLifecycleWriteTransaction(this.db, transaction)
      throw error
    }
  }

  resumeFederatedWorkerForTerminalRelay(dispatchId: string): WorkerDispatchRow {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const worker = this.orchestration.workerDispatches.getWorkerDispatch(dispatchId)
      const dispatch = this.orchestration.dispatches.getDispatchContextById(dispatchId)
      if (!worker || !dispatch || worker.state !== 'stopping') {
        throw new OrchestrationError('dispatch_inactive', `Dispatch ${dispatchId} is not stopping.`)
      }
      transitionLifecycleWithDb(this.db, {
        entity: 'worker',
        id: dispatchId,
        from: 'stopping',
        to: 'ready',
        projection: { stage: 'remote_report_pending', updated_at: new Date().toISOString() }
      })
      const task = this.orchestration.tasks.getTask(dispatch.task_id)
      if (task?.status === 'blocked') {
        transitionLifecycleWithDb(this.db, {
          entity: 'task',
          id: dispatch.task_id,
          from: 'blocked',
          to: 'dispatched'
        })
      }
      this.db.exec('COMMIT')
      return this.orchestration.workerDispatches.getWorkerDispatch(dispatchId)!
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  markWorkerStopUnknown(dispatchId: string, reason: string): WorkerDispatchRow {
    return this.notifyCrewAfter('markWorkerStopUnknown', dispatchId, () => {
      const worker = this.orchestration.workerDispatches.getWorkerDispatch(dispatchId)
      if (!worker || worker.state !== 'stopping') {
        throw new OrchestrationError('dispatch_inactive', `Dispatch ${dispatchId} is not stopping.`)
      }
      this.db.exec('SAVEPOINT mark_worker_stop_unknown')
      try {
        transitionLifecycleWithDb(this.db, {
          entity: 'worker',
          id: dispatchId,
          from: 'stopping',
          to: 'stop_unknown',
          projection: {
            stage: isStopTurnUnproven(worker) ? worker.stage : 'stop_outcome_unknown',
            last_error: reason,
            updated_at: new Date().toISOString()
          }
        })
        this.db.exec('RELEASE mark_worker_stop_unknown')
        return this.orchestration.workerDispatches.getWorkerDispatch(dispatchId)!
      } catch (error) {
        this.db.exec('ROLLBACK TO mark_worker_stop_unknown')
        this.db.exec('RELEASE mark_worker_stop_unknown')
        throw error
      }
    })
  }
}
