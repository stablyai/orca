import { DISPATCH_CIRCUIT_BREAK_FAILURES } from './dispatch-circuit-breaker'
import {
  taskVerificationReceipt,
  type WorkerVerificationReceipt
} from '../worker-verification-store'
import { OrchestrationStore } from '../orchestration-store'
import { markUnreadFollowUpMail } from './worker-follow-up-lineage'
import type { TaskRow, WorkerReportOutcome, WorkerReportSettlement } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { settleActiveDispatchesForTask } from './dispatch-completion'
import { getActiveDispatchForTask } from './task-dispatch-reconciliation'
import {
  findConflictingActiveAttempt,
  settleTaskForAttemptResult,
  settleRemoteAttemptResult
} from './attempt-task-settlement'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import {
  isWorkerStateIn,
  reportCorrectsUnobservedPrompt,
  SETTLEABLE_WORKER_STATES,
  UNPROVEN_WORKER_STATES
} from '../../workers/reports/worker-report-admission'

type WorkerReportObservation = {
  id: string
  authorityId: string
  homeReceivedAt: number
}

type WorkerReportSettlementParams = {
  taskId: string
  dispatchId: string
  outcome: WorkerReportOutcome
  result: string
  observation?: WorkerReportObservation
  verification?: WorkerVerificationReceipt
  /** The worker's own report, after which its unread mail continues it. */
  continuesWorker?: true
  /** Set when the agent never started: counts toward the breaker, as `failWorkerStart` does. */
  startFailure?: { status: 'failed' | 'circuit_broken'; reason: string }
}

const WORKER_REPORT_TRANSACTION_SAVEPOINT = 'worker_report_transaction'

function recordAcceptedReportFact(db: OrchestrationDb, params: WorkerReportSettlementParams): void {
  if (!params.observation) {
    return
  }
  const last = db.db
    .prepare(
      'SELECT MAX(sequence) AS sequence FROM attempt_observation_facts WHERE dispatch_id = ?'
    )
    .get(params.dispatchId) as { sequence: number | null }
  db.attemptObservations.recordAttemptObservation({
    id: params.observation.id,
    dispatchId: params.dispatchId,
    sequence: (last.sequence ?? -1) + 1,
    authorityId: params.observation.authorityId,
    authorityClock: 'home',
    facet: 'worker_report',
    payload: { status: 'accepted', outcome: params.outcome, reportId: params.observation.id },
    sourceObservedAt: null,
    executionReceivedAt: null,
    homeReceivedAt: params.observation.homeReceivedAt
  })
}

function verificationForSettlement(task: TaskRow, params: WorkerReportSettlementParams) {
  if (!task.verify_command) {
    return { required: false, failedChecks: 0 }
  }
  const verification = params.verification ?? taskVerificationReceipt(task)
  const attempt = verification?.dispatchId === params.dispatchId ? verification : undefined
  return {
    required: params.outcome === 'succeeded' && attempt?.status !== 'passed',
    failedChecks: params.outcome === 'failed' ? (attempt?.failedChecks ?? 0) : 0
  }
}

export class WorkerReportStore extends OrchestrationStore {
  findConflictingAttempt(taskId: string, dispatchId: string): { id: string } | undefined {
    return findConflictingActiveAttempt(this.orchestration, taskId, dispatchId)
  }

  settleWorkerReport(params: WorkerReportSettlementParams): WorkerReportSettlement {
    return this.notifyCrewAfter('settleWorkerReport', params, () =>
      runLifecycleWriteTransaction(this.db, WORKER_REPORT_TRANSACTION_SAVEPOINT, () =>
        this.settleWorkerReportInTransaction(params)
      )
    )
  }

  settleWorkerReportInTransaction(params: WorkerReportSettlementParams): WorkerReportSettlement {
    return this.notifyCrewAfter('settleWorkerReportInTransaction', params, () => {
      const task = this.orchestration.tasks.getTask(params.taskId)
      if (!task) {
        return {
          action: 'rejected',
          code: 'unknown_task',
          reason: `Unknown task ${params.taskId}.`
        }
      }
      const dispatch = this.orchestration.dispatches.getDispatchContextById(params.dispatchId)
      if (!dispatch) {
        return {
          action: 'rejected',
          code: 'unknown_dispatch',
          reason: `Unknown dispatch ${params.dispatchId}.`
        }
      }
      if (dispatch.task_id !== params.taskId) {
        return {
          action: 'rejected',
          code: 'task_dispatch_mismatch',
          reason: `Dispatch ${params.dispatchId} belongs to task ${dispatch.task_id}, not ${params.taskId}.`
        }
      }

      // This report settled once already; a retry or reopening of the Task since does not make it late.
      if (
        params.observation &&
        this.db
          .prepare('SELECT 1 FROM attempt_observation_facts WHERE id = ? AND dispatch_id = ?')
          .get(params.observation.id, params.dispatchId)
      ) {
        return { action: 'settled', outcome: params.outcome, duplicate: true }
      }
      const expectedDispatchStatus = params.outcome === 'succeeded' ? 'completed' : 'failed'
      const expectedTaskStatus = params.outcome === 'succeeded' ? 'completed' : 'failed'
      // Check before duplicate detection (#16095).
      const settledByUnobservedPrompt = reportCorrectsUnobservedPrompt(
        this.orchestration,
        dispatch,
        task
      )
      const reportingWorker = this.orchestration.workerDispatches.getWorkerDispatch(
        params.dispatchId
      )
      const settledDispatchStatus =
        dispatch.status === 'circuit_broken' ? 'failed' : dispatch.status
      if (
        !settledByUnobservedPrompt &&
        settledDispatchStatus === expectedDispatchStatus &&
        task.status === expectedTaskStatus
      ) {
        return { action: 'settled', outcome: params.outcome, duplicate: true }
      }
      const unprovenWorker = isWorkerStateIn(UNPROVEN_WORKER_STATES, reportingWorker?.state)
      const reconnectingWorker =
        (dispatch.status === 'pending' || dispatch.status === 'dispatched') &&
        task.status === 'blocked' &&
        unprovenWorker
      const reportingStart =
        dispatch.status === 'pending' &&
        task.status === 'dispatched' &&
        reportingWorker?.state === 'starting'
      const previousDispatchStatus = settledByUnobservedPrompt
        ? dispatch.status
        : reconnectingWorker || reportingStart
          ? dispatch.status
          : 'dispatched'
      const previousTaskStatus = settledByUnobservedPrompt
        ? 'failed'
        : reconnectingWorker
          ? 'blocked'
          : 'dispatched'
      if (dispatch.status !== previousDispatchStatus || task.status !== previousTaskStatus) {
        return {
          action: 'rejected',
          code: 'inactive_dispatch',
          reason: `inactive dispatch ${params.dispatchId}: it or task ${params.taskId} is already settled.`
        }
      }
      const conflictingWorker = this.findConflictingAttempt(params.taskId, params.dispatchId)
      if (conflictingWorker) {
        return {
          action: 'rejected',
          code: 'inactive_dispatch',
          reason: `Task ${params.taskId} still has active supervised Dispatch ${conflictingWorker.id}; stop or settle it before completing ${params.dispatchId}.`
        }
      }
      const latest = getActiveDispatchForTask(this.orchestration, params.taskId)
      if (!reportingWorker && latest?.id !== params.dispatchId) {
        return {
          action: 'rejected',
          code: 'stale_dispatch',
          reason: `Dispatch ${params.dispatchId} is not the current dispatch for task ${params.taskId}.`
        }
      }
      const verification = verificationForSettlement(task, params)
      if (verification.required) {
        return {
          action: 'rejected',
          code: 'verification_required',
          reason: 'This Dispatch has no passing runtime verification.'
        }
      }
      const verificationCircuitBroken = verification.failedChecks >= DISPATCH_CIRCUIT_BREAK_FAILURES
      const siblingDispatchIds = this.db
        .prepare(
          `SELECT id FROM dispatch_contexts INDEXED BY idx_dispatch_active_task
       WHERE task_id = ? AND id != ? AND status IN ('pending', 'dispatched')`
        )
        .all(params.taskId, params.dispatchId)
        .flatMap(({ id }) => (typeof id === 'string' ? [id] : []))

      this.db.exec('SAVEPOINT settle_worker_report')
      if (settledByUnobservedPrompt) {
        // A paired coordinator gets the correction once, after all its writes; see peer_run_corrections.
        this.db
          .prepare('INSERT INTO peer_run_corrections (dispatch_id) VALUES (?)')
          .run(params.dispatchId)
      }
      const now = new Date().toISOString()
      const dispatchTransition = transitionLifecycleWithDb(this.db, {
        entity: 'dispatch',
        id: params.dispatchId,
        from: settledByUnobservedPrompt
          ? dispatch.status
          : reconnectingWorker || reportingStart
            ? ['pending', 'dispatched']
            : 'dispatched',
        to:
          params.startFailure?.status ??
          (verificationCircuitBroken ? 'circuit_broken' : undefined) ??
          (params.outcome === 'succeeded' || !settledByUnobservedPrompt
            ? expectedDispatchStatus
            : dispatch.status),
        projection: {
          completed_at: now,
          failure_count: verificationCircuitBroken
            ? Math.max(dispatch.failure_count, verification.failedChecks)
            : dispatch.failure_count + (params.startFailure ? 1 : 0),
          last_failure:
            params.startFailure?.reason ??
            (params.outcome === 'failed' ? params.result : dispatch.last_failure),
          capability_revoked_at: dispatch.capability_revoked_at ?? now
        },
        ...(settledByUnobservedPrompt ? { correction: 'unobserved_prompt_report' as const } : {})
      })
      const taskSettled =
        dispatchTransition.changed &&
        settleTaskForAttemptResult(this.orchestration, {
          taskId: params.taskId,
          outcome: params.outcome,
          result: params.result,
          verification: params.verification,
          from: previousTaskStatus
        })
      if (!taskSettled) {
        this.db.exec('ROLLBACK TO settle_worker_report')
        this.db.exec('RELEASE settle_worker_report')
        return {
          action: 'rejected',
          code: 'inactive_dispatch',
          reason: `Dispatch ${params.dispatchId} changed while its worker report was settling.`
        }
      }
      if (settledByUnobservedPrompt) {
        transitionLifecycleWithDb(this.db, {
          entity: 'worker',
          id: params.dispatchId,
          from: 'failed',
          to: params.outcome === 'succeeded' ? 'succeeded' : 'failed',
          projection: { stage: 'settled', updated_at: new Date().toISOString() },
          correction: 'unobserved_prompt_report'
        })
        this.db
          .prepare('DELETE FROM peer_run_corrections WHERE dispatch_id = ?')
          .run(params.dispatchId)
      } else if ((unprovenWorker || reportingStart) && params.outcome === 'succeeded') {
        transitionLifecycleWithDb(this.db, {
          entity: 'worker',
          id: params.dispatchId,
          from: reportingStart ? 'starting' : UNPROVEN_WORKER_STATES,
          to: 'ready',
          projection: { last_error: null }
        })
        transitionLifecycleWithDb(this.db, {
          entity: 'worker',
          id: params.dispatchId,
          from: 'ready',
          to: 'succeeded',
          projection: { stage: 'settled', updated_at: new Date().toISOString() }
        })
      } else if (reportingWorker) {
        transitionLifecycleWithDb(this.db, {
          entity: 'worker',
          id: params.dispatchId,
          // Success reconnects through ready above; only failure settles directly here.
          from:
            params.outcome === 'succeeded' ? 'ready' : [...SETTLEABLE_WORKER_STATES, 'starting'],
          to: params.outcome === 'succeeded' ? 'succeeded' : 'failed',
          projection: { stage: 'settled', updated_at: new Date().toISOString() }
        })
      }
      settleActiveDispatchesForTask(
        this.orchestration,
        params.taskId,
        expectedDispatchStatus,
        params.outcome === 'failed' ? params.result : undefined
      )
      this.orchestration.questions.closeQuestionsForDispatch(
        params.dispatchId,
        params.continuesWorker === true && reportingWorker !== undefined
      )
      for (const sibling of siblingDispatchIds) {
        this.orchestration.questions.closeQuestionsForDispatch(sibling)
      }
      if (reportingWorker && this.orchestration.workerAutoReleaseEnabled?.() !== false) {
        this.orchestration.terminalAutoRelease.armWorkerTerminalAutoReleaseStatement(
          params.dispatchId
        )
      }
      recordAcceptedReportFact(this.orchestration, params)
      this.markUnreadMailForFollowUp(params.dispatchId)
      this.db.exec('RELEASE settle_worker_report')
      return { action: 'settled', outcome: params.outcome, duplicate: false }
    })
  }

  /** Joins the caller's transaction, so a restart still continues the worker with mail it never read. */
  markUnreadMailForFollowUp(dispatchId: string): void {
    markUnreadFollowUpMail(this.orchestration, dispatchId)
  }

  settleRemoteAttemptResult(params: {
    taskId: string
    dispatchId: string
    outcome: WorkerReportOutcome
    result: string
    correctedUnobservedPrompt: boolean
  }): WorkerReportSettlement {
    return settleRemoteAttemptResult(this.orchestration, params)
  }
}
