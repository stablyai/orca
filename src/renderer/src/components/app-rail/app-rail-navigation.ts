import type { UISlice } from '@/store/slices/ui/ui-slice-contract'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import {
  findLiveTerminalHistoryIndex,
  isLiveEntry,
  isViewEntry
} from '@/store/slices/ui/workspace-navigation-history'
import { selectWorkspaceListAutoHidden } from '@/lib/workspace/sidebar-visibility/workspace-list-auto-hide'
import { shownStartPage } from '@/store/slices/ui/start-page-state'
import { selectRailPageHidesWorkspaceList } from './app-rail-layout'
import { selectSidebarShowingAgents } from '@/lib/activity-center-enabled'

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
type RailNavigationStore = {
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
 * rewind), then the cursor aligns with the nearest live entry for the shown start page or active workspace
 * (falling back to the nearest earlier live workspace when none matches).
 */
export function returnToTerminalView(store: RailNavigationStore): void {
  const { getState } = store
  const closed = new Set<UISlice['activeView']>()
  let view = getState().activeView
  if (view === 'terminal') {
    return
  }
  const startCursor = getState().worktreeNavHistoryIndex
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
  const matched = findLiveTerminalHistoryIndex(state, startCursor)
  if (matched !== null) {
    if (matched !== state.worktreeNavHistoryIndex) {
      store.setState({ worktreeNavHistoryIndex: matched })
    }
    return
  }
  const current = state.worktreeNavHistory[state.worktreeNavHistoryIndex]
  // Returning to a shown start page keeps its history entry selected so Back/Forward stay aligned.
  const onShownStartPage =
    typeof current === 'object' &&
    current.kind === 'start-page' &&
    Boolean(state.startPages) &&
    shownStartPage(state.startPages)?.id === current.id
  if (current !== undefined && isViewEntry(current) && !onShownStartPage) {
    const index = findPrevLiveWorkspaceHistoryIndex(state)
    if (index !== null) {
      store.setState({ worktreeNavHistoryIndex: index })
    }
  }
}

/** The list column's two rail items: Workspaces shows the workspace list, Activity the inbox. */
type ListRailItemId = 'workspaces' | 'activity'

function listRailItemBody(item: ListRailItemId): UISlice['sidebarBody'] {
  return item === 'activity' ? 'agents' : 'workspaces'
}

function isListRailItemActive(
  state: Pick<UISlice, 'activeView' | 'sidebarBody'> &
    Partial<Pick<AppState, 'settings' | 'appRailIntroStage'>>,
  item: ListRailItemId
): boolean {
  if (state.activeView !== 'terminal') {
    return false
  }
  const showingAgents = selectSidebarShowingAgents({
    sidebarBody: state.sidebarBody,
    settings: state.settings ?? null,
    appRailIntroStage: state.appRailIntroStage
  })
  return item === 'activity' ? showingAgents : !showingAgents
}

/**
 * Re-clicking an active list item (Workspaces or Activity) toggles the list; from anywhere else it returns to the
 * list showing that body and never collapses it. Workspaces clicked on another page leaves an auto-hidden list hidden:
 * the workspace is what the user went back to, and docking the list would refit its terminals.
 */
export function activateListRailItem(store: RailNavigationStore, item: ListRailItemId): void {
  const { getState } = store
  if (isListRailItemActive(getState(), item)) {
    getState().toggleSidebar()
    return
  }
  const returning = item === 'workspaces' && getState().activeView !== 'terminal'
  returnToTerminalView(store)
  getState().setSidebarBody(listRailItemBody(item))
  if (!getState().sidebarOpen && !(returning && selectWorkspaceListAutoHidden(getState()))) {
    getState().setSidebarOpen(true)
  }
}

/** Re-clicking an active Workspaces toggles the list; from anywhere else it returns to the list and never collapses it. */
function activateWorkspacesRailItem(store: RailNavigationStore): void {
  activateListRailItem(store, 'workspaces')
}

/**
 * On a rail page (rail on), commands about the workspace list (the sidebar toggle, Cmd+B and the Agent Dashboard) go
 * to Workspaces with the list showing, then run `action`. Returns false anywhere else, so the caller does what it
 * always did. The store writes land before `action`, so a drawer it opens commits with the list already showing and
 * never sees the collapsed list close it.
 */
export function showWorkspaceListThen(store: RailNavigationStore, action?: () => void): boolean {
  if (!selectRailPageHidesWorkspaceList(store.getState())) {
    return false
  }
  activateWorkspacesRailItem(store)
  if (!store.getState().sidebarOpen) {
    store.getState().setSidebarOpen(true)
  }
  action?.()
  return true
}

/** On a rail page (rail on), go to Workspaces and keep the list open or closed as the user saved it. */
export function leaveRailPageForWorkspaces(store: RailNavigationStore): void {
  if (selectRailPageHidesWorkspaceList(store.getState())) {
    returnToTerminalView(store)
    store.getState().setSidebarBody('workspaces')
  }
}

/** A rail page is hiding the (still mounted) workspace list: the list's own shortcuts must not act on hidden rows. */
export function listHiddenByRailPage(): boolean {
  return selectRailPageHidesWorkspaceList(useAppStore.getState())
}

/** Every rail exit from Settings goes through Settings' discard check; Cancel leaves everything as it was. */
export function navigateFromRail(intent: () => void): void {
  void leaveSettingsThen(() => useAppStore.getState().activeView === 'settings', intent)
}
