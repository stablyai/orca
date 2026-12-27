import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { UISlice } from '@/store/slices/ui/ui-slice-contract'
import type { AppRailIntroStage } from '@/store/slices/ui/ui-slice-contract-contextual'

/** Matches the right sidebar's side activity bar. */
export const APP_RAIL_WIDTH = 40

/** The workspace list column; rail items that fill it point here with aria-controls. */
export const WORKSPACE_LIST_REGION_ID = 'workspace-list-region'

// Every field is required so a reader that lists its store keys cannot leave one out.
type AppRailOnState = {
  settings: Pick<
    GlobalSettings,
    'experimentalAppRail' | 'appRailAutoHide' | 'leftSidebarAutoHide'
  > | null
  appRailIntroStage: AppRailIntroStage | null
}
type AppRailLayoutState = AppRailOnState & Pick<UISlice, 'appRailPreview'>

/** The rail is on: saved, or shown by the intro's preview without saving the setting. */
export function isAppRailOn(state: AppRailOnState): boolean {
  return state.settings?.experimentalAppRail === true || state.appRailIntroStage === 'preview'
}

export function selectAppRailVisible(state: AppRailOnState): boolean {
  // Set windows (project and bot) keep a scoped sidebar without the app-wide navigation rail.
  return isMainWindow() && isAppRailOn(state)
}

/** The rail is on but hidden off the left edge; it floats back over the content on hover or keyboard focus. */
export function selectAppRailAutoHide(state: AppRailLayoutState): boolean {
  // Dock the rail for the tour without adding a preference to Keep's settings write.
  const preferences = state.appRailPreview?.preferences ?? state.settings
  return selectAppRailVisible(state) && preferences?.appRailAutoHide === true
}

/** Width the rail takes from the layout: an auto-hidden rail floats over the content and takes none. */
export function selectAppRailWidth(state: AppRailLayoutState): number {
  return selectAppRailVisible(state) && !selectAppRailAutoHide(state) ? APP_RAIL_WIDTH : 0
}

/** Pages that live on the rail below Workspaces, in this order. With the rail on, each fills the page and hides the list. */
export const APP_RAIL_DESTINATION_IDS = [
  'tasks',
  'automations',
  'artifacts',
  'skills',
  'plugins',
  'mobile'
] as const
export type AppRailDestinationId = (typeof APP_RAIL_DESTINATION_IDS)[number]

type AppRailPageState = AppRailOnState & Pick<UISlice, 'activeView'>

/** A rail destination is open with the rail on: the page fills the width and the workspace list body collapses. */
export function selectRailPageHidesWorkspaceList(state: AppRailPageState): boolean {
  return (
    selectAppRailVisible(state) && APP_RAIL_DESTINATION_IDS.some((id) => id === state.activeView)
  )
}

export const showsWorkspaceSidebarForView = (v: TopLevelView): boolean =>
  v !== 'settings' && v !== 'activity' && v !== 'space'

/**
 * Whether the workspace list is shown. Only layout reads this; the saved `sidebarOpen` is never written for a rail
 * page, so leaving the page restores exactly what the user chose.
 */
export function selectWorkspaceListOpen(
  state: AppRailPageState & Pick<UISlice, 'sidebarOpen'>
): boolean {
  return state.sidebarOpen && !selectRailPageHidesWorkspaceList(state)
}

/** The same, and the open page has a workspace list at all. */
export function selectWorkspaceListShown(
  state: AppRailPageState & Pick<UISlice, 'sidebarOpen'>
): boolean {
  return showsWorkspaceSidebarForView(state.activeView) && selectWorkspaceListOpen(state)
}

type WorkspaceListState = AppRailPageState & Pick<UISlice, 'sidebarOpen'>

/**
 * The collapsed list auto-hides: it stays mounted off the left edge and floats over the content, taking no width.
 * Independent of the view, so a rail that came out with the list stays under the pointer when its click opens a page.
 */
export function selectWorkspaceListAutoHidden(
  state: Pick<WorkspaceListState, 'settings' | 'sidebarOpen'>
): boolean {
  return state.settings?.leftSidebarAutoHide === true && !state.sidebarOpen && isMainWindow()
}

/** The list's rows are mounted: docked open, or auto-hidden and one hover away. */
export function selectWorkspaceListMounted(
  state: Pick<WorkspaceListState, 'settings' | 'sidebarOpen'>
): boolean {
  return state.sidebarOpen || selectWorkspaceListAutoHidden(state)
}

/** The list works at its full width, docked or floating. Constant across a peek, so peeking cancels nothing in it. */
export function selectWorkspaceListLive(state: WorkspaceListState): boolean {
  return selectWorkspaceListMounted(state) && !selectRailPageHidesWorkspaceList(state)
}

/** Where the list starts: right of the docked rail, or of the floating rail (6px inset, 48px wide, 6px gap). */
export function selectWorkspaceListLeft(
  state: WorkspaceListState & Pick<UISlice, 'appRailPreview'>
): number {
  return selectWorkspaceListAutoHidden(state) && selectAppRailAutoHide(state)
    ? 60
    : selectAppRailWidth(state)
}

/** For flows that open the list on the side (creating a workspace): docking it would end auto-hide and refit terminals. */
export function openWorkspaceListUnlessAutoHidden(
  state: Pick<WorkspaceListState, 'settings' | 'sidebarOpen'> & Pick<UISlice, 'setSidebarOpen'>
): void {
  if (!selectWorkspaceListAutoHidden(state)) {
    state.setSidebarOpen(true)
  }
}

/** Width the rail and the workspace list take from the window together. */
export function selectLeftColumnWidth(
  state: AppRailPageState & Pick<UISlice, 'appRailPreview' | 'sidebarOpen' | 'sidebarWidth'>
): number {
  return selectAppRailWidth(state) + (selectWorkspaceListShown(state) ? state.sidebarWidth : 0)
}
