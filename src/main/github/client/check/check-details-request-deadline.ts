import {
  GITHUB_CHECK_DETAILS_HOST_TIMEOUT_MS,
  GITHUB_CHECK_DETAILS_TIMEOUT_MESSAGE
} from '#shared/github/checks/check-details-deadline'
import { createCheckDetailsAbortError } from './check-details-abort'

/** One signal for the whole request: it aborts when the caller cancels or the host's time is up. */
export function startCheckDetailsDeadline(callerSignal?: AbortSignal): {
  signal: AbortSignal
  extraPagesSignal: AbortSignal
  deadlineAt: number
  logFailure: () => Error
  stop: () => void
} {
  const controller = new AbortController()
  let hostDeadlineExpired = false
  const forwardCallerAbort = (): void => controller.abort(callerSignal?.reason)
  if (callerSignal?.aborted) {
    forwardCallerAbort()
  } else {
    callerSignal?.addEventListener('abort', forwardCallerAbort, { once: true })
  }
  const deadlineAt = Date.now() + GITHUB_CHECK_DETAILS_HOST_TIMEOUT_MS
  const hostDeadline = setTimeout(() => {
    hostDeadlineExpired = true
    controller.abort(new Error(GITHUB_CHECK_DETAILS_TIMEOUT_MESSAGE))
  }, GITHUB_CHECK_DETAILS_HOST_TIMEOUT_MS)
  // Later annotation pages are optional: they run last and must not hold back finished jobs and logs.
  const extraPagesSignal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(Math.floor(GITHUB_CHECK_DETAILS_HOST_TIMEOUT_MS / 3))
  ])
  return {
    signal: controller.signal,
    extraPagesSignal,
    deadlineAt,
    logFailure: () => {
      console.warn(
        'getPRCheckDetails',
        hostDeadlineExpired ? 'deadline' : callerSignal?.aborted ? 'cancelled' : 'request_failed'
      )
      if (hostDeadlineExpired && !callerSignal?.aborted) {
        return new Error(GITHUB_CHECK_DETAILS_TIMEOUT_MESSAGE)
      }
      if (callerSignal?.aborted) {
        return createCheckDetailsAbortError()
      }
      return new Error('Could not load check details.')
    },
    stop: () => {
      clearTimeout(hostDeadline)
      callerSignal?.removeEventListener('abort', forwardCallerAbort)
    }
  }
}
