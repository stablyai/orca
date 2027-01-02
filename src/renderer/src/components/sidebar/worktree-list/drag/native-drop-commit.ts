import { getPointerDropStatusTarget } from './status-target'
import type { WorktreeDropCommitContext } from './drop-commit-context'
import { NO_WORKTREE_SIDEBAR_DROP_TARGET } from './row-state'
import { getFullDropIndexForWorktreeDragUnit } from './worktree-drag-units'
import { getWorktreeReorderDropPoint } from './worktree-lineage-drag-drop'
import type { WorktreeSidebarDragSession } from './worktree-sidebar-drag-autoscroll'

type NativeDropEvent = Pick<DragEvent, 'clientX' | 'clientY' | 'preventDefault' | 'stopPropagation'>

/** Commits what a native drop in the list means: nest under a parent, move to a status, or reorder. */
export function commitWorktreeNativeDrop(
  ctx: WorktreeDropCommitContext,
  session: WorktreeSidebarDragSession,
  event: NativeDropEvent,
  { stopsReorder }: { stopsReorder: boolean }
): void {
  const container = ctx.scrollRef.current
  const target = ctx.getEligibleLineageDropTarget(
    container
      ? getPointerDropStatusTarget({ container, x: event.clientX, y: event.clientY })
      : NO_WORKTREE_SIDEBAR_DROP_TARGET,
    session.pickedCopies
  )
  // As in dragover: an eligible parent under the pointer wins over a reorder slot.
  if (target.lineageParentIdentity) {
    event.preventDefault()
    event.stopPropagation()
    ctx.commitWorktreeLineageParentDrop(session.pickedCopies, target.lineageParentIdentity)
    return
  }
  const drop = ctx.computeWorktreeDrop(event.clientY)
  if (!drop) {
    const statusDrop = target.status
      ? ctx.computeWorktreeStatusDrop({
          pointerY: event.clientY,
          status: target.status,
          draggedKeys: session.reorderDraggedKeys
        })
      : null
    if (target.status && statusDrop) {
      event.preventDefault()
      event.stopPropagation()
      ctx.onMoveWorktreesToStatusAtIndex({
        worktreeIds: session.reorderDraggedIds,
        status: target.status,
        dropIndex: statusDrop.dropIndex,
        groups: ctx.getWorktreeDragGroups()
      })
    }
    return
  }
  // A slot inside the source group means reorder, not a status move.
  event.preventDefault()
  // The document listener runs first and keeps the list's own handler out.
  if (stopsReorder) {
    event.stopPropagation()
  }
  const rawDropPoint = getWorktreeReorderDropPoint(event, drop, ctx.scrollRef.current)
  const dropPoint =
    ctx.captureParentRetention?.(rawDropPoint, session.pickedCopies, session.sourceGroupKey) ??
    rawDropPoint
  ctx.onReorderWorktrees({
    groups: ctx.getWorktreeDragGroups(),
    sourceGroupKey: session.sourceGroupKey,
    draggedKeys: session.reorderDraggedKeys,
    dropIndex: getFullDropIndexForWorktreeDragUnit({
      groups: ctx.getWorktreeDragUnitGroups(),
      sourceGroupKey: session.sourceGroupKey,
      dropIndex: drop.dropIndex
    }),
    retainedParentIdentities: dropPoint?.retainedParentIdentities
  })
  ctx.clearReorderedWorktreeParents({
    draggedIds: session.draggedIds,
    sourceGroupKey: session.sourceGroupKey,
    pickedCopies: session.pickedCopies,
    dropPoint
  })
}
