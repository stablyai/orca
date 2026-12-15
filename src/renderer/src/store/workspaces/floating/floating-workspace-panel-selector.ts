import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { isFloatingTerminalOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-index'
import type { AppState } from '../../types'

export type FloatingWorkspacePanelVisibilityState = Pick<
  AppState,
  'settings' | 'floatingWorkspacePanelOpen'
> &
  Partial<Pick<AppState, 'floatingWorkspaceEnabledForWindow'>>

type FloatingVisibleTabCountState = Pick<
  AppState,
  'browserTabsByWorktree' | 'openFiles' | 'tabsByWorktree' | 'unifiedTabsByWorktree'
>
export type EmptyFloatingWorkspacePanelState = FloatingWorkspacePanelVisibilityState &
  FloatingVisibleTabCountState
type FloatingVisibleTabCountCache = {
  terminalTabs: NonNullable<AppState['tabsByWorktree'][string]>
  browserTabs: NonNullable<AppState['browserTabsByWorktree'][string]>
  openFiles: AppState['openFiles']
  unifiedTabs: NonNullable<AppState['unifiedTabsByWorktree'][string]>
  count: number
}

const EMPTY_TABS: TerminalTab[] = []
const EMPTY_BROWSER_TABS: NonNullable<AppState['browserTabsByWorktree'][string]> = []
const EMPTY_UNIFIED_TABS: NonNullable<AppState['unifiedTabsByWorktree'][string]> = []

let floatingVisibleTabCountCache: FloatingVisibleTabCountCache | null = null

/** Panel is visible only with feature enabled, owned by this window (W11), and panel open; closed panels are aria-hidden. */
export function selectFloatingWorkspacePanelVisible(
  state: FloatingWorkspacePanelVisibilityState
): boolean {
  return (
    selectFloatingWorkspaceEnabled(state) &&
    state.floatingWorkspacePanelOpen &&
    isFloatingTerminalOwnedByThisWindow()
  )
}

export function selectFloatingWorkspaceEnabled(
  state: Pick<
    FloatingWorkspacePanelVisibilityState,
    'settings' | 'floatingWorkspaceEnabledForWindow'
  >
): boolean {
  return (
    state.settings?.floatingTerminalEnabled === true ||
    state.floatingWorkspaceEnabledForWindow === true
  )
}

export function selectFloatingVisibleTabCount(state: FloatingVisibleTabCountState): number {
  const terminalTabs = state.tabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? EMPTY_TABS
  const browserTabs =
    state.browserTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? EMPTY_BROWSER_TABS
  const unifiedTabs =
    state.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID] ?? EMPTY_UNIFIED_TABS
  const cached = floatingVisibleTabCountCache
  if (
    cached &&
    cached.terminalTabs === terminalTabs &&
    cached.browserTabs === browserTabs &&
    cached.openFiles === state.openFiles &&
    cached.unifiedTabs === unifiedTabs
  ) {
    return cached.count
  }

  let terminalIds: Set<string> | null = null
  let browserIds: Set<string> | null = null
  let editorIds: Set<string> | null = null
  let count = 0
  for (const tab of unifiedTabs) {
    if (tab.contentType === 'terminal') {
      if (!terminalIds) {
        terminalIds = new Set<string>()
        for (const entry of terminalTabs) {
          terminalIds.add(entry.id)
        }
      }
      count += terminalIds.has(tab.entityId) ? 1 : 0
    } else if (tab.contentType === 'browser') {
      if (!browserIds) {
        browserIds = new Set<string>()
        for (const entry of browserTabs) {
          browserIds.add(entry.id)
        }
      }
      count += browserIds.has(tab.entityId) ? 1 : 0
    } else if (
      tab.contentType === 'simulator' ||
      tab.contentType === 'agent-session' ||
      tab.contentType === 'file-explorer'
    ) {
      // Simulator/structured-chat tabs have no backing records; unified tabs are the visible floating items.
      count += 1
    } else {
      if (!editorIds) {
        editorIds = new Set<string>()
        for (const file of state.openFiles) {
          if (file.worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
            editorIds.add(file.id)
          }
        }
      }
      count += editorIds.has(tab.entityId) ? 1 : 0
    }
  }

  floatingVisibleTabCountCache = {
    terminalTabs,
    browserTabs,
    openFiles: state.openFiles,
    unifiedTabs,
    count
  }
  return count
}

export function selectEmptyFloatingWorkspacePanelVisible(
  state: EmptyFloatingWorkspacePanelState
): boolean {
  return selectFloatingWorkspacePanelVisible(state) && selectFloatingVisibleTabCount(state) === 0
}
