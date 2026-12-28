import {
  ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
  isWorkerStartTimeoutWithinTimerLimit,
  resolveFederationAttachDeadlineMs,
  resolveWorkerStartReadinessTimeoutMs,
  resolveWorkerStartClientTimeoutMs
} from '../../../../../../../../shared/orchestration/orchestration-timing-budgets'

export function resolveFederatedWorkerStartBudgets(
  timeoutMs: number | undefined,
  setupTimeoutMs = 0,
  nowMs = Date.now()
) {
  if (!isWorkerStartTimeoutWithinTimerLimit(timeoutMs, setupTimeoutMs)) {
    throw new Error(
      '--timeout-ms is too large for worker-start transport grace; the derived timeout must fit within the timer limit.'
    )
  }
  // Match client normalization so invalid/non-positive timeouts use one default across local/federated transports.
  const readinessTimeoutMs = resolveWorkerStartReadinessTimeoutMs(timeoutMs)
  const waitMs = readinessTimeoutMs + setupTimeoutMs
  const outerDeadlineMs = nowMs + resolveWorkerStartClientTimeoutMs(waitMs)
  return {
    readinessTimeoutMs,
    outerDeadlineMs,
    preflightTimeoutMs: ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
    attachDeadlineMs: resolveFederationAttachDeadlineMs({
      readinessTimeoutMs: waitMs,
      outerDeadlineMs,
      nowMs
    })
  }
}
