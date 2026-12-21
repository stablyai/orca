import { app } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { setMainUiLanguage } from '../../i18n/main-i18n'
import { rebuildAppMenu } from '../../menu/register-app-menu'
import { rebuildSystemTrayMenu } from '../../tray/system-tray'
import { track } from '../../telemetry/client'
import { trackAutomaticAccountSwitchingSettingUpdate } from '../../telemetry/automatic-account-switch-limit-telemetry'
import {
  SETTINGS_CHANGED_WHITELIST,
  type SettingsChangedKey
} from '../../../shared/telemetry/schemas/telemetry-property-schemas'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  claimHeldHermesRepair,
  isHookStartupQuitting,
  pendingAgentHookBirthProof
} from '../../agent-hooks/installation/agent-hook-birth-proof'
import { applyElectronProxySettings } from '../../network/proxy-settings'
import { applyBrowserSessionProxies } from '../../browser/sessions/proxy/browser-session-proxy'
import { applyProxyToElectronUpdaterSession } from '../../updater/lifecycle/electron-updater-proxy-session'
import { getLoadedBrowserSessionRegistry } from '../../browser/loaded-browser-singletons'
import { prepareLocalWorktreeRootsForRepos } from '../../workspaces/creation/worktree-root-preparation'
import { scheduleCurrentWorktreeBaseDirectoryWatcherSync } from '../worktrees/creation/worktree-base-directory-watcher'
import { haveSameDisabledTuiAgents } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import {
  hermesArgumentsProfile,
  hermesLaunchNeedsPlugin,
  hermesSettingsHome
} from '../../hermes/hermes-arguments-profile'
import { structuredAgentConfiguredArgs } from '../../native-chat/agent-launch/structured-agent-configured-args'

const SETTINGS_CHANGED_WHITELIST_SET = new Set<string>(SETTINGS_CHANGED_WHITELIST)

// Electron menus do not react to settings; rebuild appearance checkboxes after writes.
const APPEARANCE_MENU_KEYS: readonly (keyof GlobalSettings)[] = [
  'showTasksButton',
  'showAutomationsButton',
  'showMobileButton',
  'showTitlebarAppName'
]

function hermesNamedProfile(settings: GlobalSettings): string | null {
  const profile = hermesArgumentsProfile(() => structuredAgentConfiguredArgs('hermes', settings))
  return profile === 'default' ? null : profile
}

function hermesRepairCurrent(
  before: GlobalSettings,
  result: GlobalSettings,
  latest: GlobalSettings
): boolean {
  if (!isAgentStatusHooksEnabledForAgent(latest, 'hermes')) {
    return false
  }
  const home = hermesSettingsHome(latest, '')
  const profile = hermesNamedProfile(latest)
  return (
    home === hermesSettingsHome(result, '') &&
    (profile === hermesNamedProfile(result) ||
      (profile === null && hermesSettingsHome(before, '') !== home))
  )
}

export async function applySettingsUpdateSideEffects(args: {
  store: Store
  sanitizedArgs: Partial<GlobalSettings>
  before: GlobalSettings
  result: GlobalSettings
}): Promise<void> {
  const { store, sanitizedArgs, before, result } = args

  if (
    'experimentalAgentDashboardPopout' in sanitizedArgs &&
    before.experimentalAgentDashboardPopout !== result.experimentalAgentDashboardPopout
  ) {
    track('agent_dashboard_enabled', {
      enabled: result.experimentalAgentDashboardPopout === true
    })
  }
  trackAutomaticAccountSwitchingSettingUpdate(before, result, sanitizedArgs)
  const proxySettingsChanged =
    ('httpProxyUrl' in sanitizedArgs && before.httpProxyUrl !== result.httpProxyUrl) ||
    ('httpProxyBypassRules' in sanitizedArgs &&
      before.httpProxyBypassRules !== result.httpProxyBypassRules)
  if (proxySettingsChanged) {
    // Start every authority before yielding so requests cannot enter between their barriers.
    // Restored sessions can already be active while hub startup is still pending.
    const activeBrowserProfiles =
      getLoadedBrowserSessionRegistry()?.listMaterializedProfiles() ?? []
    const [defaultSessionResult, browserSessionsResult] = await Promise.allSettled([
      applyElectronProxySettings(result),
      applyBrowserSessionProxies(activeBrowserProfiles, result),
      applyProxyToElectronUpdaterSession(result)
    ])
    if (defaultSessionResult.status === 'rejected') {
      console.warn('[settings] failed to apply network proxy settings')
    }
    if (browserSessionsResult.status === 'rejected') {
      console.warn('[settings] failed to apply network proxy settings to browser sessions')
    }
  }
  const hookSettingChanged =
    ('agentStatusHooksEnabled' in sanitizedArgs &&
      (result.agentStatusHooksEnabled ||
        before.agentStatusHooksEnabled !== result.agentStatusHooksEnabled)) ||
    ('disabledTuiAgents' in sanitizedArgs &&
      !haveSameDisabledTuiAgents(before.disabledTuiAgents, result.disabledTuiAgents))
  const hermesOnly = !hookSettingChanged && hermesLaunchNeedsPlugin(before, result)
  const agentViewRelevant =
    hookSettingChanged ||
    'claudeSubagentNavigationEnabled' in sanitizedArgs ||
    before.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR !==
      result.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR
  const birthProof = pendingAgentHookBirthProof()
  if (birthProof && (agentViewRelevant || hermesOnly)) {
    await birthProof
  }
  const latestSettings = birthProof ? store.getSettings() : result
  const quittingAfterProof = Boolean(birthProof && isHookStartupQuitting(store))
  if (
    !birthProof ||
    (agentViewRelevant &&
      (!quittingAfterProof ||
        latestSettings.claudeSubagentNavigationEnabled === false ||
        !isAgentStatusHooksEnabledForAgent(latestSettings, 'claude')))
  ) {
    const { getClaudeAgentViewService } = await import('../../claude/agent-view/agent-view-service')
    await getClaudeAgentViewService().reconcile(latestSettings)
  }
  const hookDirectionCurrent =
    !birthProof ||
    (latestSettings.agentStatusHooksEnabled === result.agentStatusHooksEnabled &&
      haveSameDisabledTuiAgents(result.disabledTuiAgents, latestSettings.disabledTuiAgents) &&
      (!hermesOnly ||
        (hermesRepairCurrent(before, result, latestSettings) &&
          (!quittingAfterProof || latestSettings.agentStatusHooksEnabled === false) &&
          claimHeldHermesRepair(birthProof, store))))
  if (
    (hookSettingChanged || hermesOnly) &&
    hookDirectionCurrent &&
    (!quittingAfterProof || latestSettings.agentStatusHooksEnabled === false)
  ) {
    try {
      const [{ applyAgentStatusHooksEnabled }, { recordManagedHookInstallFailure }] =
        await Promise.all([
          import('../../agent-hooks/installation/managed-agent-hook-controls'),
          import('../../agent-hooks/installation/install-telemetry')
        ])
      await applyAgentStatusHooksEnabled(latestSettings.agentStatusHooksEnabled, latestSettings, {
        agents: hermesOnly ? ['hermes'] : undefined,
        userInitiated: true,
        shouldHydrateShellPath: app.isPackaged,
        onInstallError: recordManagedHookInstallFailure,
        shouldContinue: (agent) =>
          (!birthProof || !isHookStartupQuitting(store)) &&
          isAgentStatusHooksEnabledForAgent(store.getSettings(), agent)
      })
    } catch (error) {
      console.warn('[settings] failed to reconcile managed agent hooks:', error)
    }
  }
  if ('uiLanguage' in sanitizedArgs && before.uiLanguage !== result.uiLanguage) {
    await setMainUiLanguage(result.uiLanguage)
    rebuildAppMenu()
    rebuildSystemTrayMenu()
  }
  if (
    ('workspaceDir' in sanitizedArgs && before.workspaceDir !== result.workspaceDir) ||
    ('nestWorkspaces' in sanitizedArgs && before.nestWorkspaces !== result.nestWorkspaces)
  ) {
    void prepareLocalWorktreeRootsForRepos(store)
    scheduleCurrentWorktreeBaseDirectoryWatcherSync()
  }
  if (APPEARANCE_MENU_KEYS.some((key) => key in sanitizedArgs)) {
    rebuildAppMenu()
  }

  // Emit only allowlisted keys without raw values; new value kinds require matching schema support.
  for (const key of Object.keys(sanitizedArgs)) {
    if (!SETTINGS_CHANGED_WHITELIST_SET.has(key)) {
      continue
    }
    const beforeValue = (before as Record<string, unknown>)[key]
    const afterValue = (result as Record<string, unknown>)[key]
    if (beforeValue === afterValue) {
      continue
    }
    if (typeof afterValue !== 'boolean') {
      // Unsupported value kinds must not be guessed.
      continue
    }
    track('settings_changed', {
      setting_key: key as SettingsChangedKey,
      value_kind: 'bool'
    })
  }
}
