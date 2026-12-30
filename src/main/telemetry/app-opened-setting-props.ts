import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '#shared/agent-accounts/automatic-switch-providers'
import { getManagedDataAccountService } from '../managed-data-accounts/service'
import { resolveDesktopBunAotRuntimePath } from '../../shared/runtime/desktop-bun-aot-runtime'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { resolveAutomaticUpdateMode } from '#shared/updater/automatic-update-mode'
import { unifiedSidebarMode } from './unified-sidebar-mode'
import { isHealthSampled } from './event-sampling'
import { pendingAgentHookBirthProof } from '../agent-hooks/installation/agent-hook-birth-proof'
import { agentHookProfile, agentHookState, agentHookSurface } from './agent-hook-telemetry'

function savedOpenCodeAccounts() {
  try {
    const count = getManagedDataAccountService().list('opencode').accounts.length
    return count === 0 ? '0' : count === 1 ? '1' : '2+'
  } catch {
    return 'unreadable'
  }
}

/** Setting states main stamps on app_opened: one row per session gives adoption without an extra event. */
export function appOpenedSettingProps(settings: GlobalSettings) {
  const appRail = settings.experimentalAppRail === true
  const birthProofPending = pendingAgentHookBirthProof() !== null
  return {
    agent_dashboard_enabled: settings.experimentalAgentDashboardPopout === true,
    automatic_update_mode: resolveAutomaticUpdateMode(settings),
    bun_aot_runtime_enabled: resolveDesktopBunAotRuntimePath() !== null,
    opencode_saved_accounts: savedOpenCodeAccounts(),
    automatic_account_switching: settings.automaticAccountSwitching === true,
    automatic_account_switch_disabled_providers: AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.filter(
      (p) => settings.automaticAccountSwitchingByProvider?.[p] === false
    ),
    unified_sidebar_mode: unifiedSidebarMode(settings),
    app_rail_enabled: appRail,
    activity_center_enabled: appRail && settings.experimentalActivityCenter === true,
    app_rail_auto_hide: appRail && settings.appRailAutoHide === true,
    bot_workspace_cleanup_enabled: settings.workspaceCleanupPolicy?.botWorkspaces.enabled !== false,
    ...(isHealthSampled(settings.telemetry?.installId) ? { health_sampled: true as const } : {}),
    ...(birthProofPending ? {} : { hook_profile: agentHookProfile(settings) }),
    hooks: agentHookState(settings, birthProofPending),
    surface: agentHookSurface(settings)
  }
}
