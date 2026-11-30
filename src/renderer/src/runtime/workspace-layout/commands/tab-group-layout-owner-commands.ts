// Leaf facade for tab-group layout-owner commands; switch-on implementation lives in tab-group-layout-owner-dispatch.

import { useAppStore } from '@/store/index'
import type { TabSplitDirection } from '@/store/slices/tabs/tabs-slice-contract'
import { mirrorWebRuntimeTabMove } from '../../web-session-tabs-sync/placement/web-runtime-tab-move-mirror'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { requireRendererLayoutOwner } from '../renderer-layout-owner-slot'

export type TabDrop =
  | { kind: 'reorder'; tabId: string; groupId: string; tabOrder: string[] }
  | { kind: 'move'; tabId: string; groupId: string; index?: number }
  | { kind: 'split'; tabId: string; groupId: string; direction: TabSplitDirection }

/** A caller that selects the moved tab itself: it hears main refuse, and decides whether a move main
 *  hands back is still wanted. It watches the store for the drawn move. */
export type TabDropCompletion = {
  refused: () => void
  moveHere: (move: () => void) => void
}

type TabReorder = Extract<TabDrop, { kind: 'reorder' }>

/** Reorder within one group via main when it owns layout, else locally with the web-runtime mirror; true means main took it. */
export function reorderTabInGroup(worktreeId: string, reorder: TabReorder): boolean {
  if (ORCA_LAYOUT_OWNER_IS_MAIN && dropTabThroughLayoutOwner(worktreeId, reorder)) {
    return true
  }
  useAppStore.getState().reorderUnifiedTabs(reorder.groupId, reorder.tabOrder)
  mirrorWebRuntimeTabMove({
    kind: 'reorder',
    worktreeId,
    tabId: reorder.tabId,
    targetGroupId: reorder.groupId,
    tabOrder: reorder.tabOrder
  })
  return false
}

/** Send drops to main; refusal leaves tabs in place, while false delegates skipped or paired-server drops to the caller. */
export function dropTabThroughLayoutOwner(
  worktreeId: string,
  drop: TabDrop,
  completion?: TabDropCompletion
): boolean {
  return requireRendererLayoutOwner().dropTabThroughLayoutOwner(worktreeId, drop, completion)
}

/** Draw the ratio locally, then ask main to persist it. */
export function setGroupRatioThroughLayoutOwner(
  worktreeId: string,
  nodePath: string,
  ratio: number
): void {
  requireRendererLayoutOwner().setGroupRatioThroughLayoutOwner(worktreeId, nodePath, ratio)
}
