import type { UISlice } from '@/store/slices/ui/ui-slice-contract'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { isLiveEntry, isViewEntry } from '@/store/slices/ui/workspace-navigation-history'
import { selectRailPageHidesWorkspaceList } from './app-rail-layout'

type PageCloseActions = Pick<
  UISlice,
  | 'closeTaskPage'
  | 'closeAutomationsPage'
  | 'closeArtifactsPage'
  | 'closeSkillsPage'
  | 'closeSettingsPage'
  | 'closeActivityPage'
  | 'closeSpacePage'
  | 'closeMobilePage'
  | 'closePluginsPage'
>

/** The store API the rail navigates through (the real `useAppStore`, or a fake in tests). */
export type RailNavigationStore = {
  getState: () => AppState
  setState: (partial: Pick<AppState, 'worktreeNavHistoryIndex'>) => void
}

const CLOSE_PAGE: Record<Exclude<UISlice['activeView'], 'terminal'>, keyof PageCloseActions> = {
  tasks: 'closeTaskPage',
  automations: 'closeAutomationsPage',
  artifacts: 'closeArtifactsPage',
  skills: 'closeSkillsPage',
  settings: 'closeSettingsPage',
  activity: 'closeActivityPage',
  space: 'closeSpacePage',
  mobile: 'closeMobilePage',
  plugins: 'closePluginsPage'
}

/** Nearest earlier entry that is a live workspace (folder workspaces included), never a page view. */
function findPrevLiveWorkspaceHistoryIndex(state: AppState): number | null {
  for (let i = state.worktreeNavHistoryIndex - 1; i >= 0; i--) {
    const entry = state.worktreeNavHistory[i]
    if (!isViewEntry(entry) && isLiveEntry(entry, state)) {
      return i
    }
  }
  return null
}

/**
 * Leave every open page for the terminal: each page's own close runs at most once (its cleanup and history
 * rewind), then the cursor settles on the nearest earlier live workspace so Back/Forward match the terminal.
 */
export function returnToTerminalView(store: RailNavigationStore): void {
  const { getState } = store
  const closed = new Set<UISlice['activeView']>()
  let view = getState().activeView
  if (view === 'terminal') {
    return
  }
  while (view !== 'terminal' && !closed.has(view)) {
    closed.add(view)
    getState()[CLOSE_PAGE[view]]()
    view = getState().activeView
  }
  // Only a stale or cyclic previous-view chain gets here, after every page in it has already closed once.
  if (view !== 'terminal') {
    getState().setActiveView('terminal')
  }
  const state = getState()
  if (isViewEntry(state.worktreeNavHistory[state.worktreeNavHistoryIndex])) {
    const index = findPrevLiveWorkspaceHistoryIndex(state)
    if (index !== null) {
      store.setState({ worktreeNavHistoryIndex: index })
    }
  }
}

export function isWorkspacesRailItemActive(
  state: Pick<UISlice, 'activeView' | 'sidebarBody'>
): boolean {
  return state.activeView === 'terminal' && (state.sidebarBody ?? 'workspaces') === 'workspaces'
}

/** The list column's two rail items: Workspaces shows the workspace list, Activity the inbox. */
export type ListRailItemId = 'workspaces' | 'activity'

function listRailItemBody(item: ListRailItemId): UISlice['sidebarBody'] {
  return item === 'activity' ? 'agents' : 'workspaces'
}

export function isListRailItemActive(
  state: Pick<UISlice, 'activeView' | 'sidebarBody'>,
  item: ListRailItemId
): boolean {
  return (
    state.activeView === 'terminal' &&
    (state.sidebarBody ?? 'workspaces') === listRailItemBody(item)
  )
}

/**
 * Re-clicking an active list item (Workspaces or Activity) toggles the list; from anywhere else it returns to the
 * list showing that body and never collapses it.
 */
export function activateListRailItem(
  store: RailNavigationStore,
  item: ListRailItemId,
  fromSettings = false
): void {
  const { getState } = store
  // Leaving Settings always reveals the list: the view behind Settings may already be this item.
  if (!fromSettings && isListRailItemActive(getState(), item)) {
    getState().toggleSidebar()
    return
  }
  returnToTerminalView(store)
  getState().setSidebarBody(listRailItemBody(item))
  if (!getState().sidebarOpen) {
    getState().setSidebarOpen(true)
  }
}

/** Re-clicking an active Workspaces toggles the list; from anywhere else it returns to the list and never collapses it. */
export function activateWorkspacesRailItem(store: RailNavigationStore): void {
  activateListRailItem(store, 'workspaces')
}

/**
 * On a rail page (rail on), commands about the workspace list (the sidebar toggle, Cmd+B, the Agent Dashboard and the
 * Workspace Board) go to Workspaces with the list showing, then run `action`. Returns false anywhere else, so the
 * caller does what it always did. The store writes land before `action`, so a board or drawer it opens commits with
 * the list already showing and never sees the collapsed list close it.
 */
export function showWorkspaceListThen(store: RailNavigationStore, action?: () => void): boolean {
  if (!selectRailPageHidesWorkspaceList(store.getState())) {
    return false
  }
  activateWorkspacesRailItem(store)
  action?.()
  return true
}

/** A rail page is hiding the (still mounted) workspace list: the list's own shortcuts must not act on hidden rows. */
export function listHiddenByRailPage(): boolean {
  return selectRailPageHidesWorkspaceList(useAppStore.getState())
}

/**
 * Every rail exit from Settings goes through Settings' discard check; Cancel leaves everything as it was. Approved,
 * Settings closes before `intent` runs (told whether it did): the target may be the view already behind Settings.
 */
export function navigateFromRail(intent: (leftSettings: boolean) => void): void {
  void leaveSettingsThen(
    () => useAppStore.getState().settingsWindowOpen,
    () => {
      const leftSettings = useAppStore.getState().settingsWindowOpen
      if (leftSettings) {
        useAppStore.getState().closeSettingsPage()
      }
      intent(leftSettings)
    }
  )
}
