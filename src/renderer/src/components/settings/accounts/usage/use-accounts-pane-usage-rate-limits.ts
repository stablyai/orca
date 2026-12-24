import type { RateLimitState } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export type AccountsPaneUsageRateLimits = {
  miniMaxRateLimits: RateLimitState['minimax']
  deepSeekRateLimits: RateLimitState['deepseek']
  fireworksNexusRateLimits: RateLimitState['fireworksNexus']
}

export function useAccountsPaneUsageRateLimits(): AccountsPaneUsageRateLimits {
  const miniMaxRateLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.minimax)
  const deepSeekRateLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.deepseek)
  const fireworksNexusRateLimits = useAppStoreKey(
    'rateLimits',
    (rateLimits) => rateLimits.fireworksNexus
  )
  return { miniMaxRateLimits, deepSeekRateLimits, fireworksNexusRateLimits }
}

/** Scope usage readings to the owning host; DeepSeek and Nexus keys live on the remote server. */
export function accountsUsageRateLimitProps(
  local: AccountsPaneUsageRateLimits,
  remote: RateLimitState | null,
  isRemoteAccountScope: boolean
): AccountsPaneUsageRateLimits {
  return {
    miniMaxRateLimits: local.miniMaxRateLimits,
    deepSeekRateLimits: isRemoteAccountScope
      ? (remote?.deepseek ?? null)
      : local.deepSeekRateLimits,
    fireworksNexusRateLimits: isRemoteAccountScope
      ? (remote?.fireworksNexus ?? null)
      : local.fireworksNexusRateLimits
  }
}
