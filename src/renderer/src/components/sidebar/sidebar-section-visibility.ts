import { selectBotsEnabled } from '@/lib/bots-enabled'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { AppState } from '@/store/types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export const SIDEBAR_SECTIONS_ID = 'sidebar-sections'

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

/** The Unified sidebar has no Threads section to choose. */
export function isSidebarSectionOffered(settings: GlobalSettings | null, section: string): boolean {
  return section !== 'threads' || settings?.experimentalUnifiedSidebar !== true
}

export function selectProjectsListed(
  state: Pick<AppState, 'settings' | 'orcaProfileAuthStatus'>
): boolean {
  return (
    isSecondaryAppWindow() ||
    sidebarSectionVisibility(state.settings, selectBotsEnabled(state)).projects
  )
}

/** Whether bot workspaces are listed under Bots; when not, Projects lists them. Popped-out windows ignore section choices. */
export function selectBotsListed(
  state: Pick<AppState, 'settings' | 'orcaProfileAuthStatus'>
): boolean {
  const enabled = selectBotsEnabled(state)
  return isSecondaryAppWindow() ? enabled : sidebarSectionVisibility(state.settings, enabled).bots
}
