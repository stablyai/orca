import type {
  WorkspaceStatus,
  WorkspaceStatusDefinition
} from '../../../../../../shared/worktree/types'
import { getWorkspaceStatusFromGroupKey } from '../../../../../../shared/workspace/status/workspace-statuses'
import { getDragGroupSectionKey, isFolderWorkspaceDragGroupKey } from './groups'
import { getWorktreeLineageDropTargetIdentity } from './worktree-lineage-drag-drop'
import type { WorktreeSidebarStatusDropTarget } from './worktree-sidebar-drop-preview'
import type { WorktreeDropCommitContext } from './drop-commit-context'
import {
  NO_WORKTREE_SIDEBAR_DROP_TARGET,
  type WorktreePointerDrag,
  type WorktreeSidebarLineageDropTarget
} from './row-state'

export function getPointerDropStatusTarget(args: {
  container: HTMLElement
  x: number
  y: number
}): WorktreeSidebarLineageDropTarget {
  const target = document.elementFromPoint(args.x, args.y)
  if (!(target instanceof Element) || !args.container.contains(target)) {
    return NO_WORKTREE_SIDEBAR_DROP_TARGET
  }
  const pinTarget = target.closest<HTMLElement>('[data-workspace-pin-drop-target]')
  if (pinTarget && args.container.contains(pinTarget)) {
    return { status: null, isPinDrop: true, lineageParentIdentity: null }
  }
  const lineageParentIdentity = getWorktreeLineageDropTargetIdentity({
    container: args.container,
    target,
    pointerY: args.y
  })
  const statusTarget = target.closest<HTMLElement>('[data-workspace-status-drop-target]')
  return {
    status:
      statusTarget && args.container.contains(statusTarget)
        ? ((statusTarget.dataset.workspaceStatus as WorkspaceStatus | undefined) ?? null)
        : null,
    isPinDrop: false,
    lineageParentIdentity
  }
}

export function isMultiCardDrag(drag: WorktreePointerDrag): boolean {
  return drag.pickedCopies.length > 1
}

/** The card, status or pin under the pointer. Cards leaving the list under it don't change the answer. */
export function getPointerDragTarget(
  drag: WorktreePointerDrag,
  ctx: Pick<WorktreeDropCommitContext, 'scrollRef' | 'getEligibleLineageDropTarget'>,
  x: number,
  y: number
): WorktreeSidebarLineageDropTarget {
  if (isFolderWorkspaceDragGroupKey(drag.sourceGroupKey)) {
    return NO_WORKTREE_SIDEBAR_DROP_TARGET
  }
  const container = ctx.scrollRef.current
  if (container && drag.heldTarget?.scrollTop === container.scrollTop) {
    return drag.heldTarget.target
  }
  const target = ctx.getEligibleLineageDropTarget(
    container ? getPointerDropStatusTarget({ container, x, y }) : NO_WORKTREE_SIDEBAR_DROP_TARGET,
    drag.pickedCopies
  )
  if (container && isMultiCardDrag(drag)) {
    drag.heldTarget = { target, scrollTop: container.scrollTop }
  }
  return target
}

export function shouldPreferSidebarStatusDropTarget(args: {
  sourceGroupKey: string
  target: WorktreeSidebarStatusDropTarget
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
}): boolean {
  if (args.target.isPinDrop) {
    return true
  }
  if (!args.target.status) {
    return false
  }
  const sourceStatus = getWorkspaceStatusFromGroupKey(
    getDragGroupSectionKey(args.sourceGroupKey),
    args.workspaceStatuses
  )
  return sourceStatus !== null && args.target.status !== sourceStatus
}
