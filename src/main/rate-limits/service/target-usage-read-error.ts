import type {
  ProviderRateLimits,
  TargetUsageReadProvider
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { toErrorMessage } from './service-types'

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
    error: toErrorMessage(error),
    status: 'error'
  }
}
