import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { isProviderConfigured } from './status-bar-provider-visibility'

// Hide missing CLI items and toggles after detection; unknown detection preserves them to avoid cold-start flicker.
const CLI_GATED_ITEMS: ReadonlySet<StatusBarItem> = new Set([
  'claude',
  'codex',
  'gemini',
  'antigravity',
  'kimi',
  'grok',
  'zcode',
  'muse',
  'qoder'
])

export function isStatusBarItemAvailable(
  id: StatusBarItem,
  detectedAgentIds: TuiAgent[] | null
): boolean {
  if (!CLI_GATED_ITEMS.has(id)) {
    return true
  }
  if (detectedAgentIds === null) {
    return true
  }
  return detectedAgentIds.includes(id as TuiAgent)
}

/** Keep Antigravity's toggle available when configured, targeting WSL, or backed by a live reading. */
export function isAntigravityStatusBarItemAvailable(
  detectedAgentIds: TuiAgent[] | null,
  antigravity: ProviderRateLimits | null | undefined,
  antigravityTarget?: RateLimitRuntimeTarget,
  antigravityConfigured?: boolean
): boolean {
  return (
    antigravityConfigured === true ||
    antigravityTarget?.runtime === 'wsl' ||
    isProviderConfigured(antigravity) ||
    isStatusBarItemAvailable('antigravity', detectedAgentIds)
  )
}

/** A saved ZCode Coding Plan key establishes usage independently of CLI detection. */
export function isZcodeStatusBarItemAvailable(
  detectedAgentIds: TuiAgent[] | null,
  zcodePlanApiKeyConfigured: boolean | undefined
): boolean {
  return zcodePlanApiKeyConfigured === true || isStatusBarItemAvailable('zcode', detectedAgentIds)
}

/** A verified Qoder reading keeps its meter available even when PATH detection misses install dirs. */
export function isQoderStatusBarItemAvailable(
  detectedAgentIds: TuiAgent[] | null,
  qoder: ProviderRateLimits | null | undefined
): boolean {
  return isProviderConfigured(qoder) || isStatusBarItemAvailable('qoder', detectedAgentIds)
}
