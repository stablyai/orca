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
  const visibleMiniMax = getVisibleUsageProvider('minimax', rateLimits.minimax, usageSettings)
  const visibleGrok = getVisibleUsageProvider('grok', rateLimits.grok, usageSettings)
  const visibleCursor = getVisibleUsageProvider('cursor', rateLimits.cursor, usageSettings)
  const visibleCopilot = getVisibleUsageProvider('copilot', rateLimits.copilot, usageSettings)
  const visibleZcode = getVisibleUsageProvider('zcode', rateLimits.zcode, usageSettings)
  const visibleMuse = getVisibleUsageProvider('muse', rateLimits.muse, usageSettings)
  const visibleDeepSeek = getVisibleUsageProvider('deepseek', rateLimits.deepseek, usageSettings)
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
  // MiniMax supports cookie/API-key usage without an installed CLI.
  const showMiniMax = visibleMiniMax !== null && statusBarItems.includes('minimax')
  const showGrok = showCliProvider('grok', visibleGrok)
  // Cursor IDE sessions can supply usage without cursor-agent on PATH.
  const showCursor = visibleCursor !== null && statusBarItems.includes('cursor')
  const showCopilot = visibleCopilot !== null && statusBarItems.includes('copilot')
  const showZcode =
    visibleZcode !== null &&
    statusBarItems.includes('zcode') &&
    isZcodeStatusBarItemAvailable(detectedAgentIds, rateLimits.zcodePlanApiKeyConfigured)
  const showMuse = showCliProvider('muse', visibleMuse)
  // DeepSeek balance uses an API key (saved or env) without requiring an installed CLI.
  const showDeepSeek = visibleDeepSeek !== null && statusBarItems.includes('deepseek')
  // OpenCode Go usage can use web credentials independently of CLI detection.
  const visibleOpencodeGo = getVisibleUsageProvider(
    'opencode-go',
    rateLimits.opencodeGo,
    usageSettings
  )
  const showOpencodeGo = visibleOpencodeGo !== null && statusBarItems.includes('opencode-go')
  // Respect per-item visibility and match the Usage popover's order so non-readings clip first.
  const rosterProviders = sortUsageRosterProviders(
    [
      showClaude ? visibleClaude : null,
      showCodex ? visibleCodex : null,
      showGemini ? visibleGemini : null,
      showAntigravity ? visibleAntigravity : null,
      showOpencodeGo ? visibleOpencodeGo : null,
      showKimi ? visibleKimi : null,
      showMiniMax ? visibleMiniMax : null,
      showGrok ? visibleGrok : null,
      showCursor ? visibleCursor : null,
      showCopilot ? visibleCopilot : null,
      showZcode ? visibleZcode : null,
      showMuse ? visibleMuse : null,
      showDeepSeek ? visibleDeepSeek : null
    ].filter((p): p is ProviderRateLimits => p !== null)
  )
  return { rosterProviders, showClaude, showCodex }
}
