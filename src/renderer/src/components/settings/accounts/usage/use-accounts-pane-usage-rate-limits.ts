import type { RateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** Selects host-scoped usage readings for the non-CLI prepaid/plan accounts sections. */
export function useAccountsPaneUsageRateLimits(
  isRemoteAccountScope: boolean,
  remoteRateLimits: RateLimitState | null
): {
  miniMaxRateLimits: RateLimitState['minimax']
  deepSeekRateLimits: RateLimitState['deepseek']
  bf16RateLimits: RateLimitState['bf16']
} {
  const miniMaxRateLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.minimax)
  const deepSeekRateLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.deepseek)
  const bf16RateLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.bf16)

  return {
    miniMaxRateLimits,
    deepSeekRateLimits: isRemoteAccountScope
      ? (remoteRateLimits?.deepseek ?? null)
      : deepSeekRateLimits,
    bf16RateLimits: isRemoteAccountScope ? (remoteRateLimits?.bf16 ?? null) : bf16RateLimits
  }
}
