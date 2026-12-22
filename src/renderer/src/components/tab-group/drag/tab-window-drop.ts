import { buildTabWindowMenuModel } from '@/components/tab-bar/pane-actions/tab-window-menu-model'
import { moveTabToNewWindow, moveTabsToWindow } from '@/lib/workspace/ownership/tab-window-moves'
import { dropOutsideWindow } from '@/lib/workspace/ownership/window-drop'
import { getWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { isTabDragData } from './tab-drag-data'

export function dropTabOutsideWindow(event: PointerEvent, data: unknown): boolean {
  if (!isTabDragData(data)) {
    return false
  }
  const drop = dropOutsideWindow(event, (target, point) => {
    const model = buildTabWindowMenuModel(getWindowOwnershipSnapshot(), {
      scope: 'tab',
      worktreeId: data.worktreeId,
      groupId: data.groupId,
      tabId: data.unifiedTabId
    })
    if (model?.scope !== 'tab') {
      return
    }
    if (target !== null && model.destinations.some(({ windowKey }) => windowKey === target)) {
      return moveTabsToWindow(model.workspace, [model.tabId], target)
    }
    // A window that cannot take this tab falls back to opening a new tab window at the drop point.
    return model.canMoveToNewWindow
      ? moveTabToNewWindow(model.workspace, model.tabId, point)
      : undefined
  })
  return drop !== false
}
