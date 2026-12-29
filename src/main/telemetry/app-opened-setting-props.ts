import { resolveDesktopBunAotRuntimePath } from '../../shared/runtime/desktop-bun-aot-runtime'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { animationOffloadState } from '../startup/animation-offload/animation-offload-launch-state'
import { unifiedSidebarMode } from './unified-sidebar-mode'
import { isHealthSampled } from './event-sampling'
import { pendingAgentHookBirthProof } from '../agent-hooks/installation/agent-hook-birth-proof'
import { agentHookProfile, agentHookState, agentHookSurface } from './agent-hook-telemetry'

/** Setting states main stamps on app_opened: one row per session gives adoption without an extra event. */
export function appOpenedSettingProps(settings: GlobalSettings) {
  const appRail = settings.experimentalAppRail === true
  const birthProofPending = pendingAgentHookBirthProof() !== null
  return {
    agent_dashboard_enabled: settings.experimentalAgentDashboardPopout === true,
    bun_aot_runtime_enabled: resolveDesktopBunAotRuntimePath() !== null,
    animation_offload: animationOffloadState(),
    automatic_account_switching: settings.automaticAccountSwitching === true,
    unified_sidebar_mode: unifiedSidebarMode(settings),
    app_rail_enabled: appRail,
    activity_center_enabled: appRail && settings.experimentalActivityCenter === true,
    app_rail_auto_hide: appRail && settings.appRailAutoHide === true,
    slack_question_cards_enabled: settings.experimentalSlackQuestionCards === true,
    bot_workspace_cleanup_enabled: settings.workspaceCleanupPolicy?.botWorkspaces.enabled !== false,
    ...(isHealthSampled(settings.telemetry?.installId) ? { health_sampled: true as const } : {}),
    ...(birthProofPending ? {} : { hook_profile: agentHookProfile(settings) }),
    hooks: agentHookState(settings, birthProofPending),
    surface: agentHookSurface(settings)
  }
}
