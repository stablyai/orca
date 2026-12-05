import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

export function codexUnavailable(
  error: string,
  status: 'error' | 'unavailable'
): ProviderRateLimits {
  return {
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status
  }
}

export function abortedCodexRateLimitResult(): ProviderRateLimits {
  return codexUnavailable('Rate-limit fetch aborted', 'error')
}
