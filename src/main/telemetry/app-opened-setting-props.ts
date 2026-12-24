import { resolveDesktopBunAotRuntimePath } from '../../shared/runtime/desktop-bun-aot-runtime'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'

/** Setting states main stamps on app_opened: one row per session gives adoption without an extra event. */
export function appOpenedSettingProps(settings: GlobalSettings) {
  const appRail = settings.experimentalAppRail === true
  return {
    agent_dashboard_enabled: settings.experimentalAgentDashboardPopout === true,
    bun_aot_runtime_enabled: resolveDesktopBunAotRuntimePath() !== null,
    automatic_account_switching: settings.automaticAccountSwitching === true,
    app_rail_enabled: appRail,
    activity_center_enabled: appRail && settings.experimentalActivityCenter === true,
    app_rail_auto_hide: appRail && settings.appRailAutoHide === true,
    slack_question_cards_enabled: settings.experimentalSlackQuestionCards === true,
    bot_workspace_cleanup_enabled: settings.workspaceCleanupPolicy?.botWorkspaces.enabled !== false
  }
}
