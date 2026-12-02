import { isTuiAgentEnabled } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../shared/status-bar/status-bar-defaults'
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
}

type UsagePolicyUI = {
  statusBarVisible?: boolean
  statusBarItems?: readonly StatusBarItem[]
}

let copilotSettingsSurfaces = 0
const copilotSettingsListeners = new Set<() => void>()

/** Accounts → Copilot is open. Hidden status-bar chips stay quiet; this surface does not. */
export function isCopilotSettingsSurfaceOpen(): boolean {
  return copilotSettingsSurfaces > 0
}

export function retainCopilotSettingsSurface(): () => void {
  copilotSettingsSurfaces += 1
  for (const listener of copilotSettingsListeners) {
    listener()
  }
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    copilotSettingsSurfaces = Math.max(0, copilotSettingsSurfaces - 1)
    for (const listener of copilotSettingsListeners) {
      listener()
    }
  }
}

export function onCopilotSettingsSurfaceChanged(listener: () => void): () => void {
  copilotSettingsListeners.add(listener)
  return () => {
    copilotSettingsListeners.delete(listener)
  }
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
    case 'antigravity':
      // Unchecking the Antigravity status item is the user's opt-out; paired viewers must not override it.
      return isTuiAgentEnabled('antigravity', disabled) &&
        statusBarItemShown &&
        (context.hasPairedViewer || statusBarVisible)
        ? 'enabled'
        : 'disabled'
    case 'cursor':
      return isTuiAgentEnabled('cursor', disabled) || usageSurfaceShown ? 'enabled' : 'disabled'
    case 'copilot':
      // The chip reads the Copilot CLI cache and does not wait for the binary, so a hidden
      // status bar stops background polls. The Accounts section is itself a reader: opening
      // it, and Refresh usage inside it, must still fetch.
      return usageSurfaceShown || isCopilotSettingsSurfaceOpen() ? 'enabled' : 'disabled'
    case 'muse':
      return isTuiAgentEnabled('muse', disabled) && usageSurfaceShown ? 'enabled' : 'disabled'
    case 'minimax':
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
