import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { DEFAULT_STATUS_BAR_ITEMS } from '#shared/status-bar/status-bar-defaults'
import type { StatusBarItem } from '#shared/ui-chrome/ui-chrome-types'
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
  const statusBarItems = ui?.statusBarItems ?? DEFAULT_STATUS_BAR_ITEMS
  const statusBarItemShown = statusBarItems.includes(provider)
  const usageSurfaceShown = context.hasPairedViewer || (statusBarVisible && statusBarItemShown)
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
      // Unchecking the Antigravity status item is the user's opt-out; paired viewers must not override it.
      return isTuiAgentEnabled('antigravity', disabled) &&
        statusBarItemShown &&
        (context.hasPairedViewer || statusBarVisible)
        ? 'enabled'
        : 'disabled'
    case 'cursor':
      // Unchecking the Cursor status item is the user's opt-out; IDE-only users still work when the CLI agent is disabled.
      return statusBarItemShown && (isTuiAgentEnabled('cursor', disabled) || usageSurfaceShown)
        ? 'enabled'
        : 'disabled'
    case 'copilot':
      // Unchecking the Copilot status item is the user's opt-out; a gh sign-in alone must not keep polling.
      return statusBarItemShown && (isTuiAgentEnabled('copilot', disabled) || usageSurfaceShown)
        ? 'enabled'
        : 'disabled'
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
    case 'radius':
      // Radius spends Pi's login; either Pi or a visible Radius reading asks for it.
      return isTuiAgentEnabled('pi', disabled) || usageSurfaceShown ? 'enabled' : 'disabled'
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
