import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type {
  ProviderRateLimits,
  RateLimitState
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  USAGE_PROVIDER_IDS,
  USAGE_PROVIDER_KEYS
} from '#shared/agent-usage/rate-limits/usage-provider-registry'
import type { StatusBarItem } from '#shared/ui-chrome/ui-chrome-types'
import {
  isAntigravityStatusBarItemAvailable,
  isStatusBarItemAvailable,
  isZcodeStatusBarItemAvailable
} from './status-bar-agent-gating'
import {
  getVisibleUsageProvider,
  type UsageProviderSettings
} from './status-bar-provider-visibility'
import { sortUsageRosterProviders } from '../usage/usage-headline-sections'

/** One roster definition for the status bar and any other usage surface. */
export function selectStatusBarUsageRoster(options: {
  rateLimits: RateLimitState
  settings: Partial<UsageProviderSettings>
  statusBarItems: readonly StatusBarItem[]
  detectedAgentIds: TuiAgent[] | null
}): ProviderRateLimits[] {
  const { rateLimits, settings, statusBarItems, detectedAgentIds } = options
  const providers: ProviderRateLimits[] = []
  for (const key of USAGE_PROVIDER_KEYS) {
    const id = USAGE_PROVIDER_IDS[key]
    if (!statusBarItems.some((item) => item === id)) {
      continue
    }
    const visible = getVisibleUsageProvider(id, rateLimits[key], settings)
    if (!visible) {
      continue
    }
    const available =
      id === 'antigravity'
        ? isAntigravityStatusBarItemAvailable(
            detectedAgentIds,
            visible,
            rateLimits.antigravityTarget,
            settings.antigravityConfigured
          )
        : id === 'zcode'
          ? isZcodeStatusBarItemAvailable(detectedAgentIds, rateLimits.zcodePlanApiKeyConfigured)
          : isStatusBarItemAvailable(id, detectedAgentIds)
    if (available) {
      providers.push(visible)
    }
  }
  return sortUsageRosterProviders(providers)
}
