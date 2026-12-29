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
import type {
  TabWorkspaceSpot,
  WindowDropTab
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import {
  moveTabToWorkspace,
  workspaceTabCanLeave
} from '@/lib/workspace/tab-moves/move-tab-to-workspace'
import { isTabDragData, type TabDragItemData } from './tab-drag-data'

/** Null for a tab no window can take: a bot's Home, or one closed while it was dragged. */
function describeDraggedTab(data: TabDragItemData): WindowDropTab | null {
  const { worktreeId, groupId, unifiedTabId: tabId } = data
  const tabs = useAppStore.getState().unifiedTabsByWorktree[worktreeId]
  if (!tabs?.some((tab) => tab.id === tabId)) {
    return null
  }
  const movable = findMovableTabOrGroup({ scope: 'tab', worktreeId, groupId, tabId })
  return (
    movable && {
      ...movable.workspace,
      canMoveToNewWindow: movable.canMoveToNewWindow,
      ...(workspaceTabCanLeave(worktreeId, tabId) ? { canChangeWorkspace: true as const } : {})
    }
  )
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
  return dropOnOtherWindow(
    event,
    data.worktreeId,
    () => describeDraggedTab(data),
    () => Promise.resolve(data.unifiedTabId)
  )
}

/** Into another workspace that window shows, else among the windows of its own, else a new one. */
export function dropOnOtherWindow(
  event: PointerEvent,
  worktreeId: string,
  describe: () => WindowDropTab | null,
  /** A pane has no tab until it is known to go somewhere. */
  takeTab: () => Promise<string | null>,
  /** The tab taken stayed in this window. */
  putBack?: () => void
): false | WindowDrop {
  let spot: TabWorkspaceSpot | null = null
  return dropOutsideWindow(
    event,
    (target, point, deadline) => {
      const tab = describe()
      if (!tab) {
        return
      }
      const workspace = { hostId: tab.hostId, workspaceKey: tab.workspaceKey }
      const plan = planTabDrop(getWindowOwnershipSnapshot(), tab, currentWindowKey(), target)
      if (spot?.opening || (!spot && plan === 'nothing')) {
        return
      }
      const landing = spot
      return takeTab().then(async (tabId) => {
        if (!tabId || deadline.aborted) {
          putBack?.()
          return false
        }
        if (landing) {
          // It reports its own refusals.
          if (!(await moveTabToWorkspace(worktreeId, tabId, landing, true))) {
            putBack?.()
          }
          return true
        }
        const moved = await (
          target !== null
            ? moveTabsToWindow(workspace, [tabId], target)
            : moveTabToNewWindow(workspace, tabId, point)
        ).catch((error: unknown) => {
          putBack?.()
          throw error
        })
        if (!moved.ok) {
          putBack?.()
        }
        return moved
      })
    },
    async (_target, point) => {
      const tab = describe()
      if (tab?.canChangeWorkspace) {
        spot = (await window.api?.ownership?.tabSpot?.(point.x, point.y, tab)) ?? null
      }
    }
  )
}
