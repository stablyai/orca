import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { copilotUnconfirmedUsage } from '../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'

export type FetchCopilotRateLimitsOptions = {
  signal?: AbortSignal
  now?: () => number
}

function cancelled(updatedAt: number): ProviderRateLimits {
  return {
    provider: 'copilot',
    session: null,
    weekly: null,
    updatedAt,
    error: 'Copilot usage refresh was cancelled.',
    status: 'error',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      failureKind: 'usage-unavailable',
      copilotUnconfirmed: true
    }
  }
}

/**
 * The account is unconfirmed, so this fetch does not open config.json and does not publish an
 * allowance. A refresh that is already cancelled stays a cancellation, not an unconfirmed reading.
 */
export function fetchCopilotRateLimits(
  options: FetchCopilotRateLimitsOptions = {}
): Promise<ProviderRateLimits> {
  const now = options.now ?? Date.now
  if (options.signal?.aborted) {
    return Promise.resolve(cancelled(now()))
  }
  return Promise.resolve(copilotUnconfirmedUsage(now()))
}
