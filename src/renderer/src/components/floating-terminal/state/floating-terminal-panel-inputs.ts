import { workspaceBrowserTabs } from '@/store/slices/browser/tabs/workspace-browser-tabs'
import type { AppState } from '@/store/types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'

type FloatingTerminalPanelState = Pick<
  AppState,
  | 'browserTabsByWorktree'
  | 'expandedPaneByTabId'
  | 'groupsByWorktree'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
>

export type FloatingTerminalPanelInputs = {
  browserTabs: NonNullable<AppState['browserTabsByWorktree'][string]>
  expandedPaneByTabId: Record<string, boolean>
  groups: NonNullable<AppState['groupsByWorktree'][string]>
  tabs: NonNullable<AppState['tabsByWorktree'][string]>
  unifiedTabs: NonNullable<AppState['unifiedTabsByWorktree'][string]>
}

type SelectorDependencies = {
  onExpandedTabVisited?: (tabId: string) => void
}

const EMPTY_BROWSER_TABS: FloatingTerminalPanelInputs['browserTabs'] = []
const EMPTY_EXPANDED_PANES: FloatingTerminalPanelInputs['expandedPaneByTabId'] = {}
const EMPTY_GROUPS: FloatingTerminalPanelInputs['groups'] = []
const EMPTY_TABS: FloatingTerminalPanelInputs['tabs'] = []
const EMPTY_UNIFIED_TABS: FloatingTerminalPanelInputs['unifiedTabs'] = []

function reuseExpandedPanesIfEqual(
  previous: Record<string, boolean>,
  next: Record<string, boolean>
): Record<string, boolean> {
  const nextKeys = Object.keys(next)
  if (Object.keys(previous).length !== nextKeys.length) {
    return next
  }
  return nextKeys.every((key) => previous[key] === next[key]) ? previous : next
}

/** Select floating surfaces, including browser views whose records remain owned by their source workspace. */
export function createFloatingTerminalPanelInputsSelector(
  dependencies: SelectorDependencies = {}
): (state: FloatingTerminalPanelState) => FloatingTerminalPanelInputs {
  let browserSource: AppState['browserTabsByWorktree'] | null = null
  let browserTabSource: FloatingTerminalPanelInputs['unifiedTabs'] | null = null
  let browserTabs = EMPTY_BROWSER_TABS
  let expandedTabsSource: FloatingTerminalPanelInputs['tabs'] | null = null
  let expandedPanesSource: AppState['expandedPaneByTabId'] | null = null
  let expandedPaneByTabId = EMPTY_EXPANDED_PANES
  let previous: FloatingTerminalPanelInputs | null = null

  return (state) => {
    const tabs = state.tabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? EMPTY_TABS
    const groups = state.groupsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? EMPTY_GROUPS
    const unifiedTabs =
      state.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? EMPTY_UNIFIED_TABS

    if (browserSource !== state.browserTabsByWorktree || browserTabSource !== unifiedTabs) {
      const next = workspaceBrowserTabs(
        state.browserTabsByWorktree,
        FLOATING_TERMINAL_WORKTREE_ID,
        unifiedTabs
      )
      if (
        next.length !== browserTabs.length ||
        next.some((tab, index) => tab !== browserTabs[index])
      ) {
        browserTabs = next
      }
      browserSource = state.browserTabsByWorktree
      browserTabSource = unifiedTabs
    }

    if (tabs !== expandedTabsSource || state.expandedPaneByTabId !== expandedPanesSource) {
      const nextExpandedPaneByTabId: Record<string, boolean> = {}
      for (const tab of tabs) {
        dependencies.onExpandedTabVisited?.(tab.id)
        if (state.expandedPaneByTabId[tab.id] === true) {
          nextExpandedPaneByTabId[tab.id] = true
        }
      }
      expandedPaneByTabId = reuseExpandedPanesIfEqual(expandedPaneByTabId, nextExpandedPaneByTabId)
      expandedTabsSource = tabs
      expandedPanesSource = state.expandedPaneByTabId
    }

    if (
      previous?.tabs === tabs &&
      previous.browserTabs === browserTabs &&
      previous.groups === groups &&
      previous.unifiedTabs === unifiedTabs &&
      previous.expandedPaneByTabId === expandedPaneByTabId
    ) {
      return previous
    }

    previous = {
      browserTabs,
      expandedPaneByTabId,
      groups,
      tabs,
      unifiedTabs
    }
    return previous
  }
}

// Scope subscriptions so ordinary workspace writes cannot rerender the retained hidden floating tree.
export const selectFloatingTerminalPanelInputs = createFloatingTerminalPanelInputsSelector()
