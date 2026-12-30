import type { UsageRateLimitFailureKind } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  CLAUDE_NO_SUBSCRIPTION_MESSAGE,
  ClaudeUsageRequestError,
  OAuthUsageError
} from './claude-oauth-usage-error'

export type ClaudeUsageErrorClassification = {
  failureKind: UsageRateLimitFailureKind
  shouldAttemptCliFallback: boolean
  shouldAttemptDelegatedRefresh: boolean
  terminal: boolean
}

const CLAUDE_MISSING_SCOPE_PATTERN =
  /\b(?:user:profile|insufficient[_ ]scope|missing[_ ]scope|scope requirement)\b/i

export function isClaudeMissingScopeMessage(message: string): boolean {
  return CLAUDE_MISSING_SCOPE_PATTERN.test(message)
}

export function classifyClaudeOAuthUsageError(error: unknown): ClaudeUsageErrorClassification {
  if (error instanceof OAuthUsageError) {
    if (error.status === 429) {
      return terminal('rate-limited')
    }
    if (error.status === 401) {
      return recoverableAuth('stale-token')
    }
    if (error.status === 403) {
      if (error.message === CLAUDE_NO_SUBSCRIPTION_MESSAGE) {
        return terminal('no-subscription')
      }
      return isClaudeMissingScopeMessage(error.message)
        ? terminal('missing-scope')
        : recoverableAuth('stale-token')
    }
    if (error.status >= 500) {
      return fallbackOnly('server')
    }
    return terminal('usage-unavailable')
  }

  if (error instanceof ClaudeUsageRequestError) {
    return fallbackOnly(error.failureKind)
  }
  return fallbackOnly('unknown')
}

function recoverableAuth(failureKind: UsageRateLimitFailureKind): ClaudeUsageErrorClassification {
  return {
    failureKind,
    shouldAttemptCliFallback: true,
    shouldAttemptDelegatedRefresh: true,
    terminal: false
  }
}

function fallbackOnly(failureKind: UsageRateLimitFailureKind): ClaudeUsageErrorClassification {
  return {
    failureKind,
    shouldAttemptCliFallback: true,
    shouldAttemptDelegatedRefresh: false,
    terminal: false
  }
}

function terminal(failureKind: UsageRateLimitFailureKind): ClaudeUsageErrorClassification {
  return {
    failureKind,
    shouldAttemptCliFallback: false,
    shouldAttemptDelegatedRefresh: false,
    terminal: true
  }
}
