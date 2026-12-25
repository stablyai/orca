import type {
  ProviderRateLimits,
  TargetUsageReadProvider
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { errorMessage } from '../../../shared/errors/error-message'

/** A runtime-target read that failed, shown in its own slot without blanking the others. */
export function usageReadError(
  provider: TargetUsageReadProvider | 'antigravity',
  error: unknown
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: errorMessage(error),
    status: 'error'
  }
}
