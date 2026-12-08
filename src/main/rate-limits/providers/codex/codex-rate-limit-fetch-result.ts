import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

export function withoutCodexResetCredits(limits: ProviderRateLimits): ProviderRateLimits {
  if (limits.rateLimitResetCredits === undefined) {
    return limits
  }
  const { rateLimitResetCredits: _resetCredits, ...withoutResetCredits } = limits
  return withoutResetCredits
}

export function abortedCodexRateLimitResult(): ProviderRateLimits {
  return {
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: 'Rate-limit fetch aborted',
    status: 'error'
  }
}
