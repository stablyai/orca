import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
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
  'muse'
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

/** Local-only TRAE toggle availability; independent of whether the item is currently checked. */
export function isTraeStatusBarItemAvailable(options: {
  detectedAgentIds: readonly TuiAgent[] | null
  settings: Pick<GlobalSettings, 'disabledTuiAgents'> | null | undefined
  isWebClient: boolean
  remoteOwned: boolean
  isWslOwner: boolean
  shownHostId: string | null
}): boolean {
  return (
    !options.isWebClient &&
    !options.remoteOwned &&
    !options.isWslOwner &&
    options.shownHostId === LOCAL_EXECUTION_HOST_ID &&
    options.settings != null &&
    isTuiAgentEnabled('trae', options.settings.disabledTuiAgents) &&
    options.detectedAgentIds?.includes('trae') === true
  )
}

/** A saved ZCode Coding Plan key establishes usage independently of CLI detection. */
export function isZcodeStatusBarItemAvailable(
  detectedAgentIds: TuiAgent[] | null,
  zcodePlanApiKeyConfigured: boolean | undefined
): boolean {
  return zcodePlanApiKeyConfigured === true || isStatusBarItemAvailable('zcode', detectedAgentIds)
}
