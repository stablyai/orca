import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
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

/** Usage read with a login inside a WSL distro, where PATH detection on Windows can't see the CLI. */
function hasWslUsageReading(limits: ProviderRateLimits | null | undefined): boolean {
  if (!limits || !hasUsageData(limits)) {
    return false
  }
  const metadata = limits.usageMetadata
  const account = metadata?.readingAccount ?? metadata?.attemptedAccount
  // Kimi has no account slot; its provenance is `<runtime>:<distro>`.
  return (
    account?.runtime === 'wsl' ||
    (limits.provider === 'kimi' && metadata?.authProvenance?.startsWith('wsl:') === true)
  )
}

/** Switching an agent off empties the detected list, so the list alone would show it again. */
function isUsageAgentEnabled(
  id: StatusBarItem,
  disabledTuiAgents: readonly TuiAgent[] | undefined
): boolean {
  return (
    isTuiAgentEnabled(id as TuiAgent, disabledTuiAgents) ||
    (id === 'claude' && isTuiAgentEnabled('claude-agent-teams', disabledTuiAgents))
  )
}

export function isStatusBarItemAvailable(
  id: StatusBarItem,
  detectedAgentIds: TuiAgent[] | null,
  limits?: ProviderRateLimits | null,
  disabledTuiAgents?: readonly TuiAgent[]
): boolean {
  if (!CLI_GATED_ITEMS.has(id)) {
    return true
  }
  if (!isUsageAgentEnabled(id, disabledTuiAgents)) {
    return false
  }
  if (detectedAgentIds === null) {
    return true
  }
  return detectedAgentIds.includes(id as TuiAgent) || hasWslUsageReading(limits)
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

export function canDetectTraeUsage(options: {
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
    isTuiAgentEnabled('trae', options.settings.disabledTuiAgents)
  )
}

/** A saved ZCode Coding Plan key establishes usage independently of CLI detection. */
export function isZcodeStatusBarItemAvailable(
  detectedAgentIds: TuiAgent[] | null,
  zcodePlanApiKeyConfigured: boolean | undefined
): boolean {
  return zcodePlanApiKeyConfigured === true || isStatusBarItemAvailable('zcode', detectedAgentIds)
}
