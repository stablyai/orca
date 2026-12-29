import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AppState } from '@/store/types'
import { selectActivityInboxEnabled, selectSidebarShowingAgents } from './activity-center-enabled'
import { selectBotsEnabled } from './bots-enabled'
import { isSecondaryAppWindow } from './workspace/ownership/window-ownership-identity'

/** Scoped windows keep the classic list even when they use the unified start page. */
export function windowUsesUnifiedSidebar(enabled: boolean | undefined): boolean {
  return enabled === true && !isSecondaryAppWindow()
}

export function sidebarSectionVisibility(settings: GlobalSettings | null, botsEnabled: boolean) {
  const bots = botsEnabled && settings?.showBotsSection !== false
  // The Unified sidebar shows threads under their workspaces instead.
  const unified = settings?.experimentalUnifiedSidebar === true
  const threads = !unified && settings?.showThreadsSection === true
  const chosen = settings?.showProjectsSection !== false
  const listed = unified
    ? // Until chosen here, someone who hid Projects and kept Threads still gets the one list.
      (settings.unifiedSidebarView?.showProjectsSection ??
      (chosen || settings.showThreadsSection === true))
    : chosen
  // Projects stays available if a feature is disabled or blocked by team policy.
  const projects = listed || (!bots && !threads)
  return { projects, bots, threads }
}

export function selectProjectsListed(
  state: Pick<AppState, 'settings' | 'orcaProfileAuthStatus'>
): boolean {
  return (
    isSecondaryAppWindow() ||
    sidebarSectionVisibility(state.settings, selectBotsEnabled(state)).projects
  )
}

/** The classic Activity view keeps New, but the rail's Activity inbox replaces the whole header. */
export function showsWorkspaceCreateControl(
  state: Pick<AppState, 'settings' | 'orcaProfileAuthStatus' | 'sidebarBody' | 'appRailIntroStage'>,
  windowSupportsHeader: boolean
): boolean {
  if (isSecondaryAppWindow()) {
    return windowSupportsHeader
  }
  return selectSidebarShowingAgents(state)
    ? !selectActivityInboxEnabled(state)
    : selectProjectsListed(state)
}
