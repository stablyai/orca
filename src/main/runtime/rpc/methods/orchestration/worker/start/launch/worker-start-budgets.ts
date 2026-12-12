import {
  ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
  isWorkerStartTimeoutWithinTimerLimit,
  resolveFederationAttachDeadlineMs,
  resolveWorkerStartReadinessTimeoutMs,
  resolveWorkerStartClientTimeoutMs,
  resolveWorkerStartWaitMs,
  WORKER_START_TIMEOUT_TOO_LARGE_MESSAGE,
  type WorkerStartWaitOptions
} from '../../../../../../../../shared/orchestration/orchestration-timing-budgets'

export function resolveFederatedWorkerStartBudgets(
  options: WorkerStartWaitOptions,
  nowMs = Date.now()
) {
  if (!isWorkerStartTimeoutWithinTimerLimit(options)) {
    throw new Error(WORKER_START_TIMEOUT_TOO_LARGE_MESSAGE)
  }
  // Match client normalization so invalid/non-positive timeouts use one default across local/federated transports.
  const readinessTimeoutMs = resolveWorkerStartReadinessTimeoutMs(options.timeoutMs)
  const waitMs = resolveWorkerStartWaitMs(options)
  const outerDeadlineMs = nowMs + resolveWorkerStartClientTimeoutMs(waitMs)
  return {
    readinessTimeoutMs,
    waitMs,
    outerDeadlineMs,
    preflightTimeoutMs: ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
    attachDeadlineMs: resolveFederationAttachDeadlineMs({ waitMs, outerDeadlineMs, nowMs })
  }
}
