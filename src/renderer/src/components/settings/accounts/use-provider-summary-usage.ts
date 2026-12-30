import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isSameRateLimitTarget } from './use-accounts-pane-roster'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

export function useProviderSummaryUsage(
  accountRuntime: AccountsPaneSectionModel['accountRuntime'],
  isRemoteAccountScope: boolean,
  remoteRateLimits: RateLimitState | null
) {
  const localAgy = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.antigravity)
  const localAgyTarget = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.antigravityTarget)
  const localAgyUsage = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.antigravityAccounts)
  const localAgyReads = useAppStoreKey(
    'rateLimits',
    (rateLimits) => rateLimits.inactiveAntigravityReads
  )
  const localAgyCliLogin = useAppStoreKey(
    'rateLimits',
    (rateLimits) => rateLimits.antigravityCliLogin
  )
  const geminiUsage = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.gemini)
  const openCodeUsage = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.opencodeGo)
  const openCodeConfigured = useAppStoreKey(
    'rateLimits',
    (rateLimits) => rateLimits.opencodeGoApiKeyConfigured
  )
  const agyTarget = isRemoteAccountScope ? remoteRateLimits?.antigravityTarget : localAgyTarget
  const matchesAgyRuntime = isSameRateLimitTarget(
    agyTarget ?? { runtime: 'host', wslDistro: null },
    { runtime: accountRuntime.runtime, wslDistro: accountRuntime.wslDistro ?? null }
  )
  return {
    credentials: {
      geminiUsage: accountRuntime.runtime === 'host' ? geminiUsage : null,
      openCodeUsage: isRemoteAccountScope ? remoteRateLimits?.opencodeGo : openCodeUsage,
      openCodeConfigured: isRemoteAccountScope
        ? remoteRateLimits?.opencodeGoApiKeyConfigured
        : openCodeConfigured
    },
    antigravity: {
      limits: matchesAgyRuntime
        ? isRemoteAccountScope
          ? remoteRateLimits?.antigravity
          : localAgy
        : null,
      accountUsage: matchesAgyRuntime
        ? isRemoteAccountScope
          ? remoteRateLimits?.antigravityAccounts
          : localAgyUsage
        : undefined,
      inactiveReads: matchesAgyRuntime
        ? isRemoteAccountScope
          ? remoteRateLimits?.inactiveAntigravityReads
          : localAgyReads
        : undefined,
      cliLoginUsage: matchesAgyRuntime
        ? isRemoteAccountScope
          ? remoteRateLimits?.antigravityCliLogin
          : localAgyCliLogin
        : undefined
    }
  }
}
