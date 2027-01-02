import { useAppStore } from '@/store/index'
import {
  currentWindowKey,
  focusWindowByKey,
  isCurrentTabWindowWorkspace,
  routeWorkspaceSelectionToOwner,
  selectInOwnerWindow,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  getProjectMarkerWindowKey,
  getWorkspaceMarkerWindowKey
} from '@/lib/workspace/ownership/window-ownership-index'
import type { WindowOwnershipLookup } from '#shared/window-ownership/window-ownership-lookup'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { PaletteItem } from '../worktree-jump-palette-model'

/** The other window a listed tab opens in; null when it is one of this window's own tabs. */
export function getJumpTabWindowKey(
  tab: { worktreeId: string; ownerWindowKey?: string },
  executionHostId: ExecutionHostId | null | undefined,
  lookup: WindowOwnershipLookup
): string | null {
  if (tab.ownerWindowKey && tab.ownerWindowKey !== currentWindowKey()) {
    return tab.ownerWindowKey
  }
  return isCurrentTabWindowWorkspace(tab.worktreeId, executionHostId, lookup.snapshot)
    ? null
    : getWorkspaceMarkerWindowKey(tab.worktreeId, executionHostId, lookup)
}

export function routeJumpWorkspaceToOwner(
  workspaceId: string,
  executionHostId: ExecutionHostId | null | undefined,
  dismissForSelection: () => void,
  metric?: 'cmd-j-workspace-open' | 'cmd-j-browser-page-open'
): boolean {
  if (!routeWorkspaceSelectionToOwner(workspaceId, executionHostId)) {
    return false
  }
  if (metric) {
    void useAppStore.getState().recordFeatureInteraction(metric)
  }
  dismissForSelection()
  return true
}

function routeJumpTabToOwner(
  workspaceId: string,
  executionHostId: ExecutionHostId | null | undefined,
  ownerWindowKey: string | undefined,
  tabId: string | undefined,
  dismissForSelection: () => void,
  metric?: 'cmd-j-workspace-open' | 'cmd-j-browser-page-open'
): boolean {
  if (ownerWindowKey && ownerWindowKey !== currentWindowKey()) {
    if (!selectInOwnerWindow(workspaceRefForRenderer(workspaceId, executionHostId), tabId)) {
      void focusWindowByKey(ownerWindowKey)
    }
    if (metric) {
      void useAppStore.getState().recordFeatureInteraction(metric)
    }
    dismissForSelection()
    return true
  }
  // A tab window holds tabs of a workspace that another window owns.
  if (isCurrentTabWindowWorkspace(workspaceId, executionHostId)) {
    return false
  }
  return routeJumpWorkspaceToOwner(workspaceId, executionHostId, dismissForSelection, metric)
}

export function routeJumpPaletteItemToOwner(
  item: PaletteItem,
  dismissForSelection: () => void
): boolean {
  if (item.type === 'browser-page') {
    return routeJumpTabToOwner(
      item.result.worktreeId,
      item.result.executionHostId,
      item.result.ownerWindowKey,
      item.result.unifiedTabId,
      dismissForSelection,
      'cmd-j-browser-page-open'
    )
  }
  if (item.type === 'simulator-tab' || item.type === 'workspace-tab') {
    return routeJumpTabToOwner(
      item.result.worktreeId,
      item.result.executionHostId,
      item.result.ownerWindowKey,
      item.result.tabId,
      dismissForSelection
    )
  }
  if (item.type === 'project-target' && item.result.kind === 'project') {
    const markerWindowKey = getProjectMarkerWindowKey(
      getRepoExecutionHostId(item.result.repo),
      item.result.repo.id
    )
    if (markerWindowKey) {
      void focusWindowByKey(markerWindowKey)
      void useAppStore.getState().recordFeatureInteraction('cmd-j')
      dismissForSelection()
      return true
    }
  }
  return false
}
