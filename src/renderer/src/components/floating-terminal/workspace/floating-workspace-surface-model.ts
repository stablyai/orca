import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '@/store/types'

export type FloatingWorkspaceSurfaceModel =
  | { kind: 'empty' }
  | { kind: 'workspace'; layout: TabGroupLayoutNode; focusedGroupId: string }

type FloatingWorkspaceSurfaceState = Pick<
  AppState,
  | 'unifiedTabsByWorktree'
  | 'groupsByWorktree'
  | 'layoutByWorktree'
  | 'activeGroupIdByWorktree'
  | 'tabsByWorktree'
  | 'browserTabsByWorktree'
  | 'openFiles'
>

const EMPTY_MODEL: FloatingWorkspaceSurfaceModel = { kind: 'empty' }

type FloatingWorkspaceSurfaceModelEntry = {
  layout: FloatingWorkspaceSurfaceState['layoutByWorktree'][string]
  terminalTabs: FloatingWorkspaceSurfaceState['tabsByWorktree'][string] | undefined
  checkedBrowsers: FloatingWorkspaceSurfaceState['browserTabsByWorktree'] | null
  checkedFiles: FloatingWorkspaceSurfaceState['openFiles'] | null
  groups: FloatingWorkspaceSurfaceState['groupsByWorktree'][string] | undefined
  storedFocusId: FloatingWorkspaceSurfaceState['activeGroupIdByWorktree'][string] | undefined
  result: FloatingWorkspaceSurfaceModel
}

// Weakly key on the live floating unified-tab array so closing or unmounting the panel retains zero files/tabs.
const surfaceModelByUnifiedTabs = new WeakMap<
  NonNullable<FloatingWorkspaceSurfaceState['unifiedTabsByWorktree'][string]>,
  FloatingWorkspaceSurfaceModelEntry
>()

/** Resolve emptiness and layout together; empty workspaces lack the layout required to mount the shared group tree. */
export function resolveFloatingWorkspaceSurfaceModel(
  state: FloatingWorkspaceSurfaceState
): FloatingWorkspaceSurfaceModel {
  const tabs = state.unifiedTabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  const layout = state.layoutByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  if (!tabs || tabs.length === 0 || !layout) {
    return EMPTY_MODEL
  }
  const terminalTabs = state.tabsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  const groups = state.groupsByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  const storedFocusId = state.activeGroupIdByWorktree[FLOATING_TERMINAL_WORKTREE_ID]
  const cached = surfaceModelByUnifiedTabs.get(tabs)
  if (
    cached &&
    cached.layout === layout &&
    cached.terminalTabs === terminalTabs &&
    (cached.checkedBrowsers === null || cached.checkedBrowsers === state.browserTabsByWorktree) &&
    (cached.checkedFiles === null || cached.checkedFiles === state.openFiles) &&
    cached.groups === groups &&
    cached.storedFocusId === storedFocusId
  ) {
    return cached.result
  }
  let terminalIds: Set<string> | null = null
  let browserIds: Set<string> | null = null
  let fileIds: Set<string> | null = null
  let checkedOpenFiles = false
  const hasVisibleTab = tabs.some((tab) => {
    if (tab.contentType === 'terminal') {
      terminalIds ??= new Set((terminalTabs ?? []).map((entry) => entry.id))
      return terminalIds.has(tab.entityId)
    }
    if (tab.contentType === 'browser') {
      browserIds ??= new Set(
        Object.values(state.browserTabsByWorktree).flatMap((entries) =>
          entries.map((entry) => entry.id)
        )
      )
      return browserIds.has(tab.entityId)
    }
    if (tab.contentType === 'agent-session' || tab.contentType === 'simulator') {
      return true
    }
    checkedOpenFiles = true
    fileIds ??= new Set(state.openFiles.map((file) => file.id))
    return fileIds.has(tab.entityId)
  })
  let result: FloatingWorkspaceSurfaceModel = EMPTY_MODEL
  if (hasVisibleTab) {
    const resolvedGroups = groups ?? []
    const focusedGroupId =
      (storedFocusId && resolvedGroups.some((group) => group.id === storedFocusId)
        ? storedFocusId
        : null) ??
      resolvedGroups.find((group) => group.activeTabId != null)?.id ??
      resolvedGroups[0]?.id
    if (focusedGroupId) {
      result = { kind: 'workspace', layout, focusedGroupId }
    }
  }
  surfaceModelByUnifiedTabs.set(tabs, {
    layout,
    terminalTabs,
    checkedBrowsers: browserIds === null ? null : state.browserTabsByWorktree,
    // Store openFiles only when a file tab actually inspected it; otherwise browser-only panels never pin openFiles.
    checkedFiles: checkedOpenFiles ? state.openFiles : null,
    groups,
    storedFocusId,
    result
  })
  return result
}
