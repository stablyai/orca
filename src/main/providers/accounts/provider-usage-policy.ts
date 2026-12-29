import { isTuiAgentEnabled } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { StatusBarItem } from '../../../shared/ui-chrome/ui-chrome-types'
import type {
  GatedUsageProvider,
  ProviderUsagePolicy,
  ProviderUsagePolicyContext
} from '../../rate-limits/service/service-types'

type UsagePolicySettings = {
  disabledTuiAgents: GlobalSettings['disabledTuiAgents']
  claudeManagedAccounts: readonly unknown[]
  codexManagedAccounts: readonly unknown[]
  geminiCliOAuthEnabled?: boolean
}

type UsagePolicyUI = {
  statusBarVisible?: boolean
  statusBarItems?: readonly StatusBarItem[]
}

/** Decide whether a host may poll a provider's usage from its agent toggle and visible surfaces. */
export function resolveProviderUsagePolicy(
  provider: GatedUsageProvider,
  settings: UsagePolicySettings,
  ui: UsagePolicyUI | undefined,
  context: ProviderUsagePolicyContext
): ProviderUsagePolicy {
  const statusBarVisible = ui?.statusBarVisible !== false
  // Unchecking a provider from statusBarItems hides only its bottom-bar chip; the Usage popover still polls it.
  const usageSurfaceShown = context.hasPairedViewer || statusBarVisible
  if (context.nativeChatPreview && !usageSurfaceShown) {
    return 'disabled'
  }
  const disabled = settings.disabledTuiAgents

  switch (provider) {
    case 'claude':
      return isTuiAgentEnabled('claude', disabled) ||
        isTuiAgentEnabled('claude-agent-teams', disabled) ||
        (usageSurfaceShown && settings.claudeManagedAccounts.length > 0)
        ? 'enabled'
        : 'disabled'
    case 'codex':
      return isTuiAgentEnabled('codex', disabled) ||
        (usageSurfaceShown && settings.codexManagedAccounts.length > 0)
        ? 'enabled'
        : 'disabled'
    case 'grok':
      return isTuiAgentEnabled('grok', disabled) ? 'enabled' : 'disabled'
    case 'kimi':
      return isTuiAgentEnabled('kimi', disabled) ? 'enabled' : 'disabled'
    case 'antigravity':
      return isTuiAgentEnabled('antigravity', disabled) && usageSurfaceShown
        ? 'enabled'
        : 'disabled'
    case 'cursor':
      // IDE-only users still work when the CLI agent is disabled while the Usage surface is shown.
      return isTuiAgentEnabled('cursor', disabled) || usageSurfaceShown ? 'enabled' : 'disabled'
    case 'copilot':
      return isTuiAgentEnabled('copilot', disabled) || usageSurfaceShown ? 'enabled' : 'disabled'
    case 'gemini':
      return settings.geminiCliOAuthEnabled === true &&
        isTuiAgentEnabled('gemini', disabled) &&
        usageSurfaceShown
        ? 'enabled'
        : 'disabled'
    case 'muse':
      return isTuiAgentEnabled('muse', disabled) && usageSurfaceShown ? 'enabled' : 'disabled'
    case 'mistral-vibe':
      return isTuiAgentEnabled('mistral-vibe', disabled) && usageSurfaceShown
        ? 'enabled'
        : 'disabled'
    case 'minimax':
    case 'deepseek':
      return usageSurfaceShown ? 'enabled' : 'disabled'
    case 'zcode':
      if (isTuiAgentEnabled('zcode', disabled)) {
        return 'enabled'
      }
      return usageSurfaceShown ? 'configured-only' : 'disabled'
    case 'opencode-go':
      if (isTuiAgentEnabled('opencode', disabled) || isTuiAgentEnabled('opencode2', disabled)) {
        return 'enabled'
      }
      return usageSurfaceShown ? 'configured-only' : 'disabled'
  }
}
