import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { UISlice } from '@/store/slices/ui/ui-slice-contract'

/** Matches the right sidebar's side activity bar. */
export const APP_RAIL_WIDTH = 40

/** The workspace list column; rail items that fill it point here with aria-controls. */
export const WORKSPACE_LIST_REGION_ID = 'workspace-list-region'

type AppRailSettingsState = {
  settings: Pick<
    GlobalSettings,
    'experimentalAppRail' | 'appRailAutoHide' | 'appRailCompactAutoHide'
  > | null
}

export function selectAppRailVisible(state: AppRailSettingsState): boolean {
  // Set windows (project and bot) keep a scoped sidebar without the app-wide navigation rail.
  return isMainWindow() && state.settings?.experimentalAppRail === true
}

/** The rail is on but hidden off the left edge; it floats back over the content on hover or keyboard focus. */
export function selectAppRailAutoHide(state: AppRailSettingsState): boolean {
  return selectAppRailVisible(state) && state.settings?.appRailAutoHide === true
}

/**
 * The saved opt-in for the compact floating pill. Read as its own boolean so the Settings toggle reflects the saved
 * choice even before auto-hide is on; the rail only applies it while auto-hide is on.
 */
export function selectAppRailCompactAutoHide(state: AppRailSettingsState): boolean {
  return state.settings?.appRailCompactAutoHide === true
}

/** Width the rail takes from the layout: an auto-hidden rail floats over the content and takes none. */
export function selectAppRailWidth(state: AppRailSettingsState): number {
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

type AppRailPageState = AppRailSettingsState & Pick<UISlice, 'activeView'>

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

/** Width the rail and the workspace list take from the window together. */
export function selectLeftColumnWidth(
  state: AppRailPageState & Pick<UISlice, 'sidebarOpen' | 'sidebarWidth'>
): number {
  const listShown = isWorkspaceSidebarVisible(state.activeView, state.sidebarOpen, state.settings)
  return selectAppRailWidth(state) + (listShown ? state.sidebarWidth : 0)
}

export const isWorkspaceSidebarVisible = (
  activeView: TopLevelView,
  sidebarOpen: boolean,
  settings: AppRailSettingsState['settings']
): boolean =>
  sidebarOpen &&
  showsWorkspaceSidebarForView(activeView) &&
  !selectRailPageHidesWorkspaceList({ activeView, settings })
