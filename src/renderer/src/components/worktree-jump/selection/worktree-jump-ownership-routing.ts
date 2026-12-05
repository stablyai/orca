import { useAppStore } from '@/store/index'
import {
  currentWindowKey,
  focusWindowByKey,
  routeWorkspaceSelectionToOwner,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { getProjectMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { PaletteItem } from '../worktree-jump-palette-model'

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
    const ref = workspaceRefForRenderer(workspaceId, executionHostId)
    const select = typeof window !== 'undefined' ? window.api?.ownership?.select : undefined
    if (select) {
      void select(ref, { focus: true, ...(tabId ? { tabId } : {}) }).catch((error: unknown) => {
        console.warn('[ownership] Failed to route tab selection to owner window:', error)
      })
    } else {
      void focusWindowByKey(ownerWindowKey)
    }
    if (metric) {
      void useAppStore.getState().recordFeatureInteraction(metric)
    }
    dismissForSelection()
    return true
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
