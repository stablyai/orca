import { app } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { setMainUiLanguage } from '../../i18n/main-i18n'
import { rebuildAppMenu } from '../../menu/register-app-menu'
import { rebuildSystemTrayMenu } from '../../tray/system-tray'
import {
  isAgentStatusHooksEnabledForAgent,
  needsFullHookReconcile
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  isHookStartupQuitting,
  pendingAgentHookBirthProof
} from '../../agent-hooks/installation/agent-hook-birth-proof'
import { applyElectronProxySettings } from '../../network/proxy-settings'
import { applyBrowserSessionProxies } from '../../browser/sessions/proxy/browser-session-proxy'
import { applyProxyToElectronUpdaterSession } from '../../updater/lifecycle/electron-updater-proxy-session'
import { applyProxyToPdfExportSessions } from '../../lib/html-to-pdf'
import { getLoadedBrowserSessionRegistry } from '../../browser/loaded-browser-singletons'
import {
  refreshWorktreeRootsAfterUpdate,
  trackChangedSettings,
  trackDashboardAndAccountSwitchingUpdate
} from './shared-settings-side-effects'
import { haveSameDisabledTuiAgents } from '../../../shared/agent-launch/catalog/tui-agent-selection'
import {
  claimHeldHermesRepair,
  releaseHeldHermesRepair,
  hermesSettingsNamedProfile,
  hermesLaunchNeedsPlugin,
  hermesSettingsHome
} from '../../hermes/hermes-arguments-profile'

// Electron menus do not react to settings; rebuild appearance checkboxes after writes.
const APPEARANCE_MENU_KEYS: readonly (keyof GlobalSettings)[] = [
  'showTasksButton',
  'showAutomationsButton',
  'showMobileButton',
  'showTitlebarAppName'
]

function hermesRepairCurrent(
  before: GlobalSettings,
  result: GlobalSettings,
  latest: GlobalSettings
): boolean {
  if (!isAgentStatusHooksEnabledForAgent(latest, 'hermes')) {
    return false
  }
  const home = hermesSettingsHome(latest, '')
  const profile = hermesSettingsNamedProfile(latest)
  return (
    home === hermesSettingsHome(result, '') &&
    (profile === hermesSettingsNamedProfile(result) ||
      (profile === null && hermesSettingsHome(before, '') !== home))
  )
}

export async function applySettingsUpdateSideEffects(args: {
  store: Store
  managedHooksDispatched?: boolean
  heldProof?: Promise<void> | null
  sanitizedArgs: Partial<GlobalSettings>
  before: GlobalSettings
  result: GlobalSettings
}): Promise<void> {
  const { store, sanitizedArgs, before, result } = args

  trackDashboardAndAccountSwitchingUpdate(args)
  const proxySettingsChanged =
    ('httpProxyUrl' in sanitizedArgs && before.httpProxyUrl !== result.httpProxyUrl) ||
    ('httpProxyBypassRules' in sanitizedArgs &&
      before.httpProxyBypassRules !== result.httpProxyBypassRules)
  if (proxySettingsChanged) {
    // Start every authority before yielding so requests cannot enter between their barriers.
    // Restored sessions can already be active while hub startup is still pending.
    const activeBrowserProfiles =
      getLoadedBrowserSessionRegistry()?.listMaterializedProfiles() ?? []
    const [defaultSessionResult, browserSessionsResult, pdfExportSessionsResult] =
      await Promise.allSettled([
        applyElectronProxySettings(result),
        applyBrowserSessionProxies(activeBrowserProfiles, result),
        applyProxyToPdfExportSessions(result),
        applyProxyToElectronUpdaterSession(result)
      ])
    if (defaultSessionResult.status === 'rejected') {
      console.warn('[settings] failed to apply network proxy settings')
    }
    if (browserSessionsResult.status === 'rejected') {
      console.warn('[settings] failed to apply network proxy settings to browser sessions')
    }
    if (pdfExportSessionsResult.status === 'rejected') {
      console.warn('[settings] failed to apply network proxy settings to PDF export sessions')
    }
  }
  const hookSettingChanged = needsFullHookReconcile(before, result, sanitizedArgs)
  const hermesOnly = !hookSettingChanged && hermesLaunchNeedsPlugin(before, result)
  const agentViewRelevant =
    hookSettingChanged ||
    'claudeSubagentNavigationEnabled' in sanitizedArgs ||
    before.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR !==
      result.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR
  const birthProof = args.heldProof ?? pendingAgentHookBirthProof()
  if (birthProof && (agentViewRelevant || hermesOnly)) {
    await birthProof
  }
  const admitted = result.agentHookAdmission?.version === 3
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
    const view = getClaudeAgentViewService().reconcile(
      admitted ? store.getSettings() : latestSettings
    )
    if (!args.managedHooksDispatched) {
      await view
    }
  }
  const hookDirectionCurrent =
    !birthProof ||
    (latestSettings.agentStatusHooksEnabled === result.agentStatusHooksEnabled &&
      haveSameDisabledTuiAgents(result.disabledTuiAgents, latestSettings.disabledTuiAgents) &&
      (!hermesOnly ||
        (hermesRepairCurrent(before, result, latestSettings) &&
          (!quittingAfterProof || latestSettings.agentStatusHooksEnabled === false) &&
          claimHeldHermesRepair(birthProof, store, latestSettings))))
  if (!args.managedHooksDispatched && (hookSettingChanged || hermesOnly) && hookDirectionCurrent) {
    try {
      const [{ applyAgentStatusHooksEnabled }, { recordManagedHookInstallFailure }] =
        await Promise.all([
          import('../../agent-hooks/installation/managed-agent-hook-controls'),
          import('../../agent-hooks/installation/install-telemetry')
        ])
      const statuses = await applyAgentStatusHooksEnabled(
        latestSettings.agentStatusHooksEnabled,
        latestSettings,
        {
          agents: hermesOnly ? ['hermes'] : undefined,
          cleanupOnly: quittingAfterProof,
          userInitiated: true,
          shouldHydrateShellPath: app.isPackaged,
          onInstallError: recordManagedHookInstallFailure,
          shouldContinue: (agent) =>
            ((!birthProof && !admitted) || quittingAfterProof || !isHookStartupQuitting(store)) &&
            isAgentStatusHooksEnabledForAgent(store.getSettings(), agent)
        }
      )
      if (birthProof && hermesOnly) {
        releaseHeldHermesRepair(birthProof, store, statuses)
      }
    } catch (error) {
      console.warn('[settings] failed to reconcile managed agent hooks:', error)
    }
  }
  if ('uiLanguage' in sanitizedArgs && before.uiLanguage !== result.uiLanguage) {
    await setMainUiLanguage(result.uiLanguage)
    rebuildAppMenu()
    rebuildSystemTrayMenu()
  }
  refreshWorktreeRootsAfterUpdate(args)
  if (APPEARANCE_MENU_KEYS.some((key) => key in sanitizedArgs)) {
    rebuildAppMenu()
  }
  trackChangedSettings(args)
}
