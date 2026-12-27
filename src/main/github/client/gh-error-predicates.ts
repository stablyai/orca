import type { PRRefreshOutcome } from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  classifyPRRefreshError,
  safePRRefreshErrorMessage
} from '../pull-requests/refresh/pr-refresh-error-classification'
import { classifyGhError } from '../api/gh-error-classification'
// Keep real error parsing available when tests mock gh-utils.
import {
  extractExecError,
  parseRetryAfterMs
} from '../../git/command-runner/process-capture/exec-error'
export function isNoPullRequestError(err: unknown): boolean {
  const message = errorMessage(err)
  return /no pull requests? found|could not find.*pull request/i.test(message)
}

export function isNotFoundGhError(err: unknown): boolean {
  // Runner diagnostics can exist only on stderr, independently of the exit message.
  return classifyGhError(extractExecError(err).stderr).type === 'not_found'
}

export function shouldStopAfterExactLookupError(err: unknown): boolean {
  return classifyGhError(extractExecError(err).stderr).type !== 'not_found'
}

export function isRepositoryInaccessibleError(err: unknown): boolean {
  const errorType = classifyPRRefreshError(err)
  return errorType === 'repo_unavailable' || errorType === 'permission'
}

export function prRefreshUpstreamError(
  err: unknown
): Extract<PRRefreshOutcome, { kind: 'upstream-error' }> {
  const errorType = classifyPRRefreshError(err)
  const outcome: Extract<PRRefreshOutcome, { kind: 'upstream-error' }> = {
    kind: 'upstream-error',
    errorType,
    message: safePRRefreshErrorMessage(errorType),
    fetchedAt: Date.now()
  }
  // Honor server cooldowns so UI retries cannot immediately hit the same limit.
  if (errorType === 'rate_limited') {
    const retryAfterMs = parseRetryAfterMs(extractExecError(err).stderr)
    if (retryAfterMs !== null && retryAfterMs > 0) {
      const retryAt = Date.now() + retryAfterMs
      outcome.nextAutoRetryAt = retryAt
      outcome.retryDisabledUntil = retryAt
    }
  }
  return outcome
}
