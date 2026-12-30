import { CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE } from '../../../../shared/agent-accounts/claude/claude-system-default-auth-warning'
import type {
  ProviderRateLimits,
  UsageRateLimitMetadata
} from '#shared/agent-usage/rate-limits/rate-limit-types'

export { CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE }

export function abortedClaudeRateLimitResult(): ProviderRateLimits {
  return {
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: 'Rate-limit fetch aborted',
    status: 'error'
  }
}

export function makeClaudeUsageResult(
  status: ProviderRateLimits['status'],
  error: string | null,
  metadata: UsageRateLimitMetadata
): ProviderRateLimits {
  return {
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status,
    usageMetadata: metadata
  }
}

// Not idle: the meter draws idle as pending, and nothing here will settle it.
export function claudeOAuthUsageDisabledResult(): ProviderRateLimits {
  return makeClaudeUsageResult('unavailable', 'Usage appears when a Claude session runs.', {
    failureKind: 'usage-unavailable',
    attemptedSources: []
  })
}

// Account rows explain host/profile failures; usage keeps its generic message.
export function claudeUsageUnavailable(): ProviderRateLimits {
  return makeClaudeUsageResult('error', 'Claude usage is unavailable right now.', {
    failureKind: 'usage-unavailable',
    attemptedSources: []
  })
}

/** The reading for a Claude setup whose billing has no usage windows to show. */
export function isClaudeNonSubscriptionUsage(limits: ProviderRateLimits): boolean {
  return (
    limits.provider === 'claude' &&
    limits.usageMetadata?.failureKind === 'usage-unavailable' &&
    limits.error === CLAUDE_NON_SUBSCRIPTION_USAGE_MESSAGE
  )
}
