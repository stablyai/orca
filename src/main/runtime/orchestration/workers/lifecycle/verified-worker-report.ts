import {
  nextVerificationReceipt,
  readWorkerVerification,
  type WorkerVerification,
  type WorkerVerificationReceipt
} from '../../db/worker-verification-store'
import { DISPATCH_CIRCUIT_BREAK_FAILURES } from '../../db/dispatch-context/dispatch-circuit-breaker'
import type {
  DispatchContextRow,
  TaskRow,
  WorkerReportOutcome
} from '../../db/orchestration-records'
import { canVerifyWorkerReport } from '../reports/worker-report-admission'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { LifecycleRejectionResult } from './lifecycle-reconciliation'

export function verifyWorkerReport(
  db: OrchestrationDb,
  params: {
    task: TaskRow
    messageId: string
    dispatch: DispatchContextRow
    outcome: WorkerReportOutcome
    verification?: WorkerVerification
  }
):
  | { action: 'settle'; outcome: WorkerReportOutcome; receipt?: WorkerVerificationReceipt }
  | (LifecycleRejectionResult & { receipt?: WorkerVerificationReceipt }) {
  const { task, messageId, dispatch, outcome, verification } = params
  if (!task.verify_command || outcome === 'failed' || dispatch.status === 'completed') {
    return { action: 'settle', outcome }
  }
  if (
    (dispatch.status === 'failed' || dispatch.status === 'circuit_broken') &&
    task.status === 'failed' &&
    task.result &&
    readWorkerVerification(task.result, dispatch.id, messageId)?.status === 'failed'
  ) {
    return { action: 'settle', outcome: 'failed' }
  }
  if (
    !verification ||
    !canVerifyWorkerReport(db, dispatch) ||
    db.workerReports.findConflictingAttempt(task.id, dispatch.id)
  ) {
    return {
      action: 'rejected',
      code: 'verification_required',
      reason: 'This Dispatch needs a successful runtime verification.'
    }
  }
  const receipt = nextVerificationReceipt(task, dispatch.id, verification)
  if (verification.status === 'passed') {
    return { action: 'settle', outcome, receipt }
  }
  return receipt.failedChecks >= DISPATCH_CIRCUIT_BREAK_FAILURES
    ? { action: 'settle', outcome: 'failed', receipt }
    : {
        action: 'rejected',
        code: 'verification_failed',
        receipt,
        reason: `Verification failed for ${dispatch.id}. Fix the workspace and send a new worker_done.`
      }
}
