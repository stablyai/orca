import { useAppStore } from '@/store/index'
import {
  focusWindowByKey,
  routeWorkspaceSelectionToOwner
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

export function routeJumpPaletteItemToOwner(
  item: PaletteItem,
  dismissForSelection: () => void
): boolean {
  if (item.type === 'browser-page') {
    return routeJumpWorkspaceToOwner(
      item.result.worktreeId,
      item.result.executionHostId,
      dismissForSelection,
      'cmd-j-browser-page-open'
    )
  }
  if (item.type === 'simulator-tab' || item.type === 'workspace-tab') {
    return routeJumpWorkspaceToOwner(
      item.result.worktreeId,
      item.result.executionHostId,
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
