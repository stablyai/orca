import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { isOwnerNotSetUpPlaceholder } from '../usage/owner-usage-rate-limits'
import {
  isAntigravityStatusBarItemAvailable,
  isStatusBarItemAvailable,
  isZcodeStatusBarItemAvailable
} from './status-bar-agent-gating'
import {
  getVisibleUsageProvider,
  type UsageProviderSettings
} from './status-bar-provider-visibility'

/** Usage setup flags for the host that owns the readings; a viewer's credentials cannot vouch for a remote host. */
export function ownerUsageSettings(
  rateLimits: RateLimitState,
  settings: GlobalSettings | null,
  remoteOwned: boolean
): Partial<UsageProviderSettings> {
  return {
    ...(remoteOwned ? {} : settings),
    minimaxCookieConfigured: rateLimits.minimaxCookieConfigured,
    minimaxApiKeyConfigured: rateLimits.minimaxApiKeyConfigured,
    opencodeGoApiKeyConfigured: rateLimits.opencodeGoApiKeyConfigured,
    grokAuthConfigured: rateLimits.grokAuthConfigured,
    cursorAuthConfigured: rateLimits.cursorAuthConfigured,
    copilotAuthConfigured: rateLimits.copilotAuthConfigured,
    zcodePlanApiKeyConfigured: rateLimits.zcodePlanApiKeyConfigured,
    deepseekApiKeyConfigured: rateLimits.deepseekApiKeyConfigured
  }
}

/** The providers a host's usage roster lists, with the same per-item visibility as its status-bar chips. */
export function selectRosterProviders(
  rateLimits: RateLimitState,
  usageSettings: Partial<UsageProviderSettings>,
  statusBarItems: StatusBarItem[],
  // Why: PATH detection describes this viewer, so remote hosts pass null.
  detectedAgentIds: TuiAgent[] | null
): ProviderRateLimits[] {
  const {
    claude,
    codex,
    gemini,
    opencodeGo,
    kimi,
    antigravity,
    minimax,
    grok,
    cursor,
    copilot,
    zcode,
    muse,
    deepseek
  } = rateLimits
  const visibleClaude = getVisibleUsageProvider('claude', claude, usageSettings)
  const visibleCodex = getVisibleUsageProvider('codex', codex, usageSettings)
  const visibleGemini = getVisibleUsageProvider('gemini', gemini, usageSettings)
  const visibleKimi = getVisibleUsageProvider('kimi', kimi, usageSettings)
  const visibleAntigravity = getVisibleUsageProvider('antigravity', antigravity, usageSettings)
  const visibleMiniMax = getVisibleUsageProvider('minimax', minimax, usageSettings)
  const visibleGrok = getVisibleUsageProvider('grok', grok, usageSettings)
  const visibleCursor = getVisibleUsageProvider('cursor', cursor, usageSettings)
  const visibleCopilot = getVisibleUsageProvider('copilot', copilot, usageSettings)
  const visibleZcode = getVisibleUsageProvider('zcode', zcode, usageSettings)
  const visibleMuse = getVisibleUsageProvider('muse', muse, usageSettings)
  const visibleDeepSeek = getVisibleUsageProvider('deepseek', deepseek, usageSettings)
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
      rateLimits.antigravityTarget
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
  const visibleOpencodeGo = getVisibleUsageProvider('opencode-go', opencodeGo, usageSettings)
  const showOpencodeGo = visibleOpencodeGo !== null && statusBarItems.includes('opencode-go')
  return (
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
    ]
      .filter((p): p is ProviderRateLimits => p !== null)
      // Why: the usage row clips from the end, so placeholders give way first.
      .sort((a, b) => Number(isOwnerNotSetUpPlaceholder(a)) - Number(isOwnerNotSetUpPlaceholder(b)))
  )
}
