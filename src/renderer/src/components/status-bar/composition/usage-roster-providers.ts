import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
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

/** The providers the status bar's usage area shows, in the Usage popover's order; the rail rings show the same. */
export function selectUsageRosterProviders({
  rateLimits,
  usageSettings,
  statusBarItems,
  detectedAgentIds,
  disabledTuiAgents
}: {
  rateLimits: RateLimitState
  usageSettings: Partial<UsageProviderSettings>
  statusBarItems: StatusBarItem[]
  detectedAgentIds: TuiAgent[] | null
  disabledTuiAgents?: Parameters<typeof isStatusBarItemAvailable>[3]
}) {
  const visibleUsage = (
    id: ProviderRateLimits['provider'],
    limits: ProviderRateLimits | null | undefined
  ): ProviderRateLimits | null => getVisibleUsageProvider(id, limits, usageSettings)
  const cliUsage = (
    id: 'claude' | 'codex' | 'gemini' | 'kimi' | 'grok' | 'muse',
    limits: ProviderRateLimits | null | undefined
  ): ProviderRateLimits | null =>
    isStatusBarItemAvailable(id, detectedAgentIds, limits, disabledTuiAgents)
      ? visibleUsage(id, limits)
      : null
  const visibleAntigravity = visibleUsage('antigravity', rateLimits.antigravity)
  const antigravityAvailable = isAntigravityStatusBarItemAvailable(
    detectedAgentIds,
    visibleAntigravity,
    rateLimits.antigravityTarget,
    usageSettings.antigravityConfigured
  )
  const zcodeAvailable = isZcodeStatusBarItemAvailable(
    detectedAgentIds,
    rateLimits.zcodePlanApiKeyConfigured
  )
  // Every meter the bar can show, including the ones the user unchecked.
  const availableUsageProviders = [
    cliUsage('claude', rateLimits.claude),
    cliUsage('codex', rateLimits.codex),
    cliUsage('gemini', rateLimits.gemini),
    antigravityAvailable ? visibleAntigravity : null,
    // Credentials establish usage for providers without a CLI check, even when the CLI is absent from PATH.
    visibleUsage('opencode-go', rateLimits.opencodeGo),
    cliUsage('kimi', rateLimits.kimi),
    visibleUsage('minimax', rateLimits.minimax),
    cliUsage('grok', rateLimits.grok),
    visibleUsage('cursor', rateLimits.cursor),
    visibleUsage('copilot', rateLimits.copilot),
    zcodeAvailable ? visibleUsage('zcode', rateLimits.zcode) : null,
    cliUsage('muse', rateLimits.muse),
    visibleUsage('deepseek', rateLimits.deepseek),
    visibleUsage('mistral-vibe', rateLimits.mistralVibe)
  ].filter((p): p is ProviderRateLimits => p !== null)
  return {
    availableUsageProviders,
    rosterProviders: sortUsageRosterProviders(
      availableUsageProviders.filter((provider) => statusBarItems.includes(provider.provider))
    )
  }
}
