import {
  getWorkerVerification,
  readWorkerVerification,
  recordWorkerVerification,
  type WorkerVerification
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
): { action: 'settle'; outcome: WorkerReportOutcome } | LifecycleRejectionResult {
  const { task, messageId, dispatch, outcome, verification } = params
  const required = getWorkerVerification(db, task.id)
  if (!required || outcome === 'failed' || dispatch.status === 'completed') {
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
  if (!verification || !canVerifyWorkerReport(db, dispatch)) {
    return {
      action: 'rejected',
      code: 'verification_required',
      reason: 'This Dispatch needs a successful runtime verification.'
    }
  }
  recordWorkerVerification(db, task.id, dispatch.id, verification)
  if (verification.status === 'passed') {
    return { action: 'settle', outcome }
  }
  const failures = (required.dispatchId === dispatch.id ? required.failedChecks : 0) + 1
  return failures >= DISPATCH_CIRCUIT_BREAK_FAILURES
    ? { action: 'settle', outcome: 'failed' }
    : {
        action: 'rejected',
        code: 'verification_failed',
        reason: `Verification failed for ${dispatch.id}. Fix the workspace and send a new worker_done.`
      }
}
