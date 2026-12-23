import { selectBotsEnabled } from '@/lib/bots-enabled'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { AppState } from '@/store/types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { SidebarSection } from '../../../../shared/sidebar-section-order'

export const SIDEBAR_SECTIONS_ID = 'sidebar-sections'

export function sidebarSectionVisibility(settings: GlobalSettings | null, botsEnabled: boolean) {
  const bots = botsEnabled && settings?.showBotsSection !== false
  const threads = settings?.showThreadsSection === true
  // Projects stays available if a feature is disabled or blocked by team policy.
  const projects = settings?.showProjectsSection !== false || (!bots && !threads)
  return { projects, bots, threads }
}

const sectionTabs: readonly SidebarSection[] = ['projects', 'bots', 'threads']

export function sidebarSectionTabs(
  settings: GlobalSettings | null,
  visibility: ReturnType<typeof sidebarSectionVisibility>
): readonly SidebarSection[] {
  return settings?.sidebarSectionLayout === 'tabs'
    ? sectionTabs.filter((section) => visibility[section])
    : []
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
