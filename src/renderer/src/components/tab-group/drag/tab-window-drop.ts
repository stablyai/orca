import { findMovableTabOrGroup } from '@/components/tab-bar/pane-actions/tab-window-menu-model'
import { moveTabToNewWindow, moveTabsToWindow } from '@/lib/workspace/ownership/tab-window-moves'
import {
  dropOutsideWindow,
  type WindowDropHighlightSource
} from '@/lib/workspace/ownership/window-drop'
import { windowDropLabel } from '@/lib/workspace/ownership/window-drop-label'
import type { WindowDrop } from '@/lib/workspace/ownership/window-drop-answer'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { planTabDrop } from '../../../../../shared/window-ownership/tab-window-destinations'
import type { WindowDropTab } from '../../../../../shared/window-ownership/window-ownership-contracts'
import { isTabDragData, type TabDragItemData } from './tab-drag-data'

/** Null for a tab no window can take: a bot's Home, or one closed while it was dragged. */
function describeDraggedTab(data: TabDragItemData): WindowDropTab | null {
  const { worktreeId, groupId, unifiedTabId: tabId } = data
  const tabs = useAppStore.getState().unifiedTabsByWorktree[worktreeId]
  if (!tabs?.some((tab) => tab.id === tabId)) {
    return null
  }
  const movable = findMovableTabOrGroup({ scope: 'tab', worktreeId, groupId, tabId })
  return movable && { ...movable.workspace, canMoveToNewWindow: movable.canMoveToNewWindow }
}

/** Main draws the outline from this with the same plan the drop uses. */
export function tabDropHighlightSource(data: TabDragItemData): WindowDropHighlightSource {
  const { groupsByWorktree, unifiedTabsByWorktree } = useAppStore.getState()
  return {
    deps: [data, groupsByWorktree[data.worktreeId], unifiedTabsByWorktree[data.worktreeId]],
    build: () => ({
      items: describeDraggedTab(data) ?? [],
      label: windowDropLabel(1, 'items', data.label)
    })
  }
}

export function dropTabOutsideWindow(event: PointerEvent, data: unknown): false | WindowDrop {
  if (!isTabDragData(data)) {
    return false
  }
  return dropOutsideWindow(event, (target, point) => {
    const tab = describeDraggedTab(data)
    if (!tab) {
      return
    }
    const workspace = { hostId: tab.hostId, workspaceKey: tab.workspaceKey }
    const plan = planTabDrop(getWindowOwnershipSnapshot(), tab, currentWindowKey(), target)
    if (plan === 'move' && target !== null) {
      return moveTabsToWindow(workspace, [data.unifiedTabId], target)
    }
    return plan === 'new-window'
      ? moveTabToNewWindow(workspace, data.unifiedTabId, point)
      : undefined
  })
}
