import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { UISlice } from '@/store/slices/ui/ui-slice-contract'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

type AutoHideState = Pick<UISlice, 'sidebarOpen'> & {
  settings: Pick<GlobalSettings, 'leftSidebarAutoHide'> | null
}

/**
 * The collapsed list auto-hides: it stays mounted off the left edge and floats over the content, taking no width.
 * Independent of the view, so a rail that came out with the list stays under the pointer when its click opens a page.
 */
export function selectWorkspaceListAutoHidden(state: AutoHideState): boolean {
  return state.settings?.leftSidebarAutoHide === true && !state.sidebarOpen && isMainWindow()
}

/** For flows that open the list on the side (creating a workspace): docking it would end auto-hide and refit terminals. */
export function openWorkspaceListUnlessAutoHidden(
  state: AutoHideState & Pick<UISlice, 'setSidebarOpen'>
): void {
  if (!selectWorkspaceListAutoHidden(state)) {
    state.setSidebarOpen(true)
  }
}
