import { useAppStore } from '../../../store/index'
import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isSameRateLimitTarget } from './use-accounts-pane-roster'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

export function useProviderSummaryUsage(
  accountRuntime: AccountsPaneSectionModel['accountRuntime'],
  isRemoteAccountScope: boolean,
  remoteRateLimits: RateLimitState | null
) {
  const localAgy = useAppStore((s) => s.rateLimits.antigravity)
  const localAgyTarget = useAppStore((s) => s.rateLimits.antigravityTarget)
  const localAgyUsage = useAppStore((s) => s.rateLimits.antigravityAccounts)
  const localAgyReads = useAppStore((s) => s.rateLimits.inactiveAntigravityReads)
  const geminiUsage = useAppStore((s) => s.rateLimits.gemini)
  const openCodeUsage = useAppStore((s) => s.rateLimits.opencodeGo)
  const openCodeConfigured = useAppStore((s) => s.rateLimits.opencodeGoApiKeyConfigured)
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
        : undefined
    }
  }
}
