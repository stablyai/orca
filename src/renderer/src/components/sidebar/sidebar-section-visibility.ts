import { sidebarSectionVisibility } from '@/lib/sidebar-section-visibility'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { AppState } from '@/store/types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export const SIDEBAR_SECTIONS_ID = 'sidebar-sections'

export { selectProjectsListed, sidebarSectionVisibility } from '@/lib/sidebar-section-visibility'

/** The Unified sidebar has no Threads section to choose. */
export function isSidebarSectionOffered(settings: GlobalSettings | null, section: string): boolean {
  return section !== 'threads' || settings?.experimentalUnifiedSidebar !== true
}

/** Whether bot workspaces are listed under Bots; when not, Projects lists them. Popped-out windows ignore section choices. */
export function selectBotsListed(
  state: Pick<AppState, 'settings' | 'orcaProfileAuthStatus'>
): boolean {
  const enabled = selectBotsEnabled(state)
  return isSecondaryAppWindow() ? enabled : sidebarSectionVisibility(state.settings, enabled).bots
}
