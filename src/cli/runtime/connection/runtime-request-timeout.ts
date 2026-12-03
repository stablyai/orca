import { ARTIFACT_CLI_REQUEST_TIMEOUT_MS } from '../../../shared/artifacts/artifacts'
import {
  isWorkerStartTimeoutWithinTimerLimit,
  resolveWorkerStartClientTimeoutMs,
  resolveWorkerStartReadinessTimeoutMs
} from '../../../shared/orchestration/orchestration-timing-budgets'
import { MAX_TIMER_DELAY_MS } from '../../../shared/concurrency/timer-delay'
import { RuntimeClientError } from './types'

const LONG_POLL_CLIENT_GRACE_MS = 10_000

export function isWaitingCheck(params: unknown): boolean {
  return (
    typeof params === 'object' &&
    params !== null &&
    'wait' in params &&
    (params as { wait: unknown }).wait === true
  )
}

export function getTimeoutMsParam(params: unknown): unknown {
  if (typeof params !== 'object' || params === null || !('timeoutMs' in params)) {
    return undefined
  }
  return (params as { timeoutMs?: unknown }).timeoutMs
}

/** The desktop may wait once on an artifact API rate limit before replaying, so allow for it. */
export function artifactMethodTimeoutMs(method: string): number {
  return method.startsWith('artifacts.') ? ARTIFACT_CLI_REQUEST_TIMEOUT_MS : 0
}

// Give server-side waits time to finish before the client transport times out.
export function resolveMethodTimeoutMs(
  method: string,
  params: unknown,
  requestTimeoutMs: number
): number {
  if (method === 'orchestration.workerStart') {
    const requestedValue = getTimeoutMsParam(params)
    const requested = typeof requestedValue === 'number' ? requestedValue : Number(requestedValue)
    if (!isWorkerStartTimeoutWithinTimerLimit(requested)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--timeout-ms is too large for worker-start transport grace; the derived timeout must be <= ${MAX_TIMER_DELAY_MS}ms.`
      )
    }
    const readiness = resolveWorkerStartReadinessTimeoutMs(requested)
    return Math.max(resolveWorkerStartClientTimeoutMs(readiness), requestTimeoutMs)
  }
  // A send to a finished worker starts its follow-up, which waits as worker-start does.
  if (method === 'orchestration.send') {
    return Math.max(resolveWorkerStartClientTimeoutMs(), requestTimeoutMs)
  }
  if ((method === 'orchestration.check' && isWaitingCheck(params)) || method === 'terminal.wait') {
    const inner = Number(getTimeoutMsParam(params))
    if (Number.isFinite(inner) && inner > 0) {
      return Math.max(inner + LONG_POLL_CLIENT_GRACE_MS, requestTimeoutMs)
    }
  }
  return Math.max(artifactMethodTimeoutMs(method), requestTimeoutMs)
}
