import type { AppState } from '@/store/types'
import { isActivityInboxEnabled } from '#shared/settings/activity-inbox-enabled'

/**
 * The Activity Center inbox (a rail button with its dot, the inbox list, and jumps to a workspace leaving it):
 * requires both the experimental Activity Center and experimental App rail settings.
 */
export function selectActivityInboxEnabled(
  state: Pick<AppState, 'settings'> & Partial<Pick<AppState, 'appRailIntroStage'>>
): boolean {
  // The intro previews the rail and its inbox together.
  if (state.appRailIntroStage === 'preview') {
    return true
  }
  return isActivityInboxEnabled(state.settings)
}

/** Whether the sidebar is showing the Activity/Agents body (false when Unified sidebar hides the legacy view). */
export function selectSidebarShowingAgents(
  state: Pick<AppState, 'sidebarBody' | 'settings'> & Partial<Pick<AppState, 'appRailIntroStage'>>
): boolean {
  return (
    state.sidebarBody === 'agents' &&
    (state.settings?.experimentalUnifiedSidebar !== true || selectActivityInboxEnabled(state))
  )
}
