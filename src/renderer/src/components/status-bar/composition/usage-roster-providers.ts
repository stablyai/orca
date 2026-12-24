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
  detectedAgentIds
}: {
  rateLimits: RateLimitState
  usageSettings: Partial<UsageProviderSettings>
  statusBarItems: StatusBarItem[]
  detectedAgentIds: TuiAgent[] | null
}): { rosterProviders: ProviderRateLimits[]; showClaude: boolean; showCodex: boolean } {
  const visibleClaude = getVisibleUsageProvider('claude', rateLimits.claude, usageSettings)
  const visibleCodex = getVisibleUsageProvider('codex', rateLimits.codex, usageSettings)
  const visibleGemini = getVisibleUsageProvider('gemini', rateLimits.gemini, usageSettings)
  const visibleKimi = getVisibleUsageProvider('kimi', rateLimits.kimi, usageSettings)
  const visibleAntigravity = getVisibleUsageProvider(
    'antigravity',
    rateLimits.antigravity,
    usageSettings
  )
  const visibleGrok = getVisibleUsageProvider('grok', rateLimits.grok, usageSettings)
  const visibleZcode = getVisibleUsageProvider('zcode', rateLimits.zcode, usageSettings)
  const visibleMuse = getVisibleUsageProvider('muse', rateLimits.muse, usageSettings)
  const showCliProvider = (
    id: 'claude' | 'codex' | 'gemini' | 'kimi' | 'grok' | 'muse',
    visible: ProviderRateLimits | null
  ): boolean =>
    visible !== null &&
    statusBarItems.includes(id) &&
    isStatusBarItemAvailable(id, detectedAgentIds)
  const showClaude = showCliProvider('claude', visibleClaude)
  const showCodex = showCliProvider('codex', visibleCodex)
  const showGemini = showCliProvider('gemini', visibleGemini)
  const showKimi = showCliProvider('kimi', visibleKimi)
  const showAntigravity =
    visibleAntigravity !== null &&
    statusBarItems.includes('antigravity') &&
    isAntigravityStatusBarItemAvailable(
      detectedAgentIds,
      visibleAntigravity,
      rateLimits.antigravityTarget,
      usageSettings.antigravityConfigured
    )
  const showGrok = showCliProvider('grok', visibleGrok)
  const showZcode =
    visibleZcode !== null &&
    statusBarItems.includes('zcode') &&
    isZcodeStatusBarItemAvailable(detectedAgentIds, rateLimits.zcodePlanApiKeyConfigured)
  const showMuse = showCliProvider('muse', visibleMuse)
  // These credentials establish usage even when the CLI is absent from PATH.
  const credentialUsage = (
    id: ProviderRateLimits['provider'],
    limits: ProviderRateLimits | null
  ): ProviderRateLimits | null =>
    statusBarItems.includes(id) ? getVisibleUsageProvider(id, limits, usageSettings) : null
  // Respect per-item visibility and match the Usage popover's order so non-readings clip first.
  const rosterProviders = sortUsageRosterProviders(
    [
      showClaude ? visibleClaude : null,
      showCodex ? visibleCodex : null,
      showGemini ? visibleGemini : null,
      showAntigravity ? visibleAntigravity : null,
      credentialUsage('opencode-go', rateLimits.opencodeGo),
      showKimi ? visibleKimi : null,
      credentialUsage('minimax', rateLimits.minimax),
      showGrok ? visibleGrok : null,
      credentialUsage('cursor', rateLimits.cursor),
      credentialUsage('copilot', rateLimits.copilot),
      showZcode ? visibleZcode : null,
      showMuse ? visibleMuse : null,
      credentialUsage('deepseek', rateLimits.deepseek),
      credentialUsage('mistral-vibe', rateLimits.mistralVibe)
    ].filter((p): p is ProviderRateLimits => p !== null)
  )
  return { rosterProviders, showClaude, showCodex }
}
