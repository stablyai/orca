import {
  getWorkerVerification,
  recordWorkerVerification,
  type WorkerVerification
} from '../../db/worker-verification-store'
import { DISPATCH_CIRCUIT_BREAK_FAILURES } from '../../db/dispatch-context/dispatch-circuit-breaker'
import type { DispatchContextRow, WorkerReportOutcome } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { LifecycleRejectionResult } from './lifecycle-reconciliation'

export function verifyWorkerReport(
  db: OrchestrationDb,
  params: {
    taskId: string
    dispatch: DispatchContextRow
    outcome: WorkerReportOutcome
    verification?: WorkerVerification
  }
): { action: 'settle'; outcome: WorkerReportOutcome } | LifecycleRejectionResult {
  const { taskId, dispatch, outcome, verification } = params
  const required = getWorkerVerification(db, taskId)
  if (!required || outcome === 'failed' || dispatch.status === 'completed') {
    return { action: 'settle', outcome }
  }
  if (!verification || !['pending', 'dispatched'].includes(dispatch.status)) {
    return {
      action: 'rejected',
      code: 'verification_required',
      reason: 'This Dispatch needs a successful runtime verification.'
    }
  }
  recordWorkerVerification(db, taskId, dispatch.id, verification)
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
