import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { Translate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { UISlice } from '@/store/slices/ui/ui-slice-contract'
import { selectOpenPluginPage } from '@/store/open-plugin-page'
import type { AppState } from '@/store/types'
import type { AppRailIntroStage } from '@/store/slices/ui/ui-slice-contract-contextual'

/** Matches the right sidebar's side activity bar. */
export const APP_RAIL_WIDTH = 40

/** The workspace list column; rail items that fill it point here with aria-controls. */
export const WORKSPACE_LIST_REGION_ID = 'workspace-list-region'

// Every field is required so a reader that lists its store keys cannot leave one out.
type AppRailOnState = {
  settings: Pick<
    GlobalSettings,
    'experimentalAppRail' | 'appRailAutoHide' | 'pluginSystemEnabled'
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

/** The list rows' labels, so the rail reads the same. */
export function railDestinationLabel(id: AppRailDestinationId, t: Translate): string {
  switch (id) {
    case 'tasks':
      return t('auto.components.sidebar.SidebarNav.fee535205b', 'Tasks')
    case 'automations':
      return t('auto.components.sidebar.SidebarNav.f323383e9a', 'Automations')
    case 'artifacts':
      return t('auto.components.sidebar.SidebarNav.artifacts', 'Artifacts')
    case 'skills':
      return t('auto.components.sidebar.SidebarNav.skills', 'Skills')
    case 'plugins':
      return t('auto.components.settings.PluginsSettingsSection.title', 'Plugins')
    case 'mobile':
      return t('auto.components.sidebar.SidebarNav.1b5c41caee', 'Orca Mobile')
  }
}

/** Store fields that say whether an open rail page hides the workspace list. */
export const RAIL_PAGE_FIELDS = [
  'settings',
  'appRailIntroStage',
  'activeView',
  'worktreeNavHistory',
  'worktreeNavHistoryIndex',
  'pluginPagesBesideList'
] as const
type AppRailPageState = AppRailOnState &
  Pick<AppState, Exclude<(typeof RAIL_PAGE_FIELDS)[number], keyof AppRailOnState>>

function openPluginPageKeepsWorkspaceList(state: AppRailPageState): boolean {
  // With plugins off, the view shows its catalog instead of the page.
  const page = state.settings?.pluginSystemEnabled ? selectOpenPluginPage(state) : null
  return page !== null && state.pluginPagesBesideList.includes(page.tabKey)
}

/** A rail destination is open with the rail on: the page fills the width and the workspace list body collapses,
 *  unless it is a plugin's page that keeps the list. */
export function selectRailPageHidesWorkspaceList(state: AppRailPageState): boolean {
  return (
    selectAppRailVisible(state) &&
    APP_RAIL_DESTINATION_IDS.some((id) => id === state.activeView) &&
    !openPluginPageKeepsWorkspaceList(state)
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

/** Width the rail and the workspace list take from the window together. */
export function selectLeftColumnWidth(
  state: AppRailPageState & Pick<UISlice, 'appRailPreview' | 'sidebarOpen' | 'sidebarWidth'>
): number {
  return selectAppRailWidth(state) + (selectWorkspaceListShown(state) ? state.sidebarWidth : 0)
}
