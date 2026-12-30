import type {
  ProviderRateLimits,
  RateLimitState
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { StatusBarItem } from '#shared/ui-chrome/ui-chrome-types'
import { sortUsageRosterProviders } from '../usage/usage-headline-sections'
import {
  isAntigravityStatusBarItemAvailable,
  isStatusBarItemAvailable,
  isZcodeStatusBarItemAvailable
} from './status-bar-agent-gating'
import {
  getVisibleUsageProvider,
  type UsageProviderSettings
} from './status-bar-provider-visibility'

/** Settings needs all available meters, while the bar and host rosters show only checked ones. */
export function selectRosterProviders(
  rateLimits: RateLimitState,
  usageSettings: Partial<UsageProviderSettings>,
  statusBarItems: StatusBarItem[],
  // Why: PATH detection describes this viewer, so remote hosts pass null.
  detectedAgentIds: TuiAgent[] | null,
  disabledTuiAgents: readonly TuiAgent[] | undefined
): { availableUsageProviders: ProviderRateLimits[]; rosterProviders: ProviderRateLimits[] } {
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
  // Respect per-item visibility and match the Usage popover's order so non-readings clip first.
  const rosterProviders = sortUsageRosterProviders(
    availableUsageProviders.filter((p) => statusBarItems.includes(p.provider))
  )
  return { availableUsageProviders, rosterProviders }
}
