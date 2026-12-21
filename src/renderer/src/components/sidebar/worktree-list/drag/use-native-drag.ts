import { getWorktreeReorderDropPoint } from './worktree-lineage-drag-drop'
import {
  uniqueDraggedIds,
  uniqueDraggedKeys,
  type DraggedWorktreeCopies
} from './dragged-worktree-copies'
import { useCallback } from 'react'
import type React from 'react'
import { getWorkspaceKanbanSidebarDropTarget } from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import { getFullDropIndexForWorktreeDragUnit } from './worktree-drag-units'
import { getWorktreeSidebarDragGrab } from './worktree-sidebar-drag-geometry'
import { getPointerDropStatusTarget } from './status-target'
import type { WorktreeDropCommitContext } from './drop-commit-context'
import type { WorktreeDragRuntime } from './use-runtime'
import type { WorktreeDragSession } from './use-session'
import { useWorktreeNativeDragAutoscroll } from './use-native-autoscroll'
import {
  applyWorktreeDropPreview,
  clearWorktreeDropPreview,
  EMPTY_WORKTREE_DRAG_PREVIEW_OFFSETS,
  NO_WORKTREE_SIDEBAR_DROP_TARGET
} from './row-state'

export function useWorktreeNativeDrag(args: {
  ctx: WorktreeDropCommitContext
  session: WorktreeDragSession
  runtime: WorktreeDragRuntime
  scrollRef: React.RefObject<HTMLDivElement | null>
  markScrollMovement: () => void
}) {
  const { ctx, session, runtime, scrollRef, markScrollMovement } = args
  const {
    nativeLatestPointRef,
    clearWorktreeDrag,
    setWorktreeDragState,
    setNativeLineageDropTargetIdentity
  } = runtime

  const startWorktreeNativeAutoscroll = useWorktreeNativeDragAutoscroll({
    ctx,
    session,
    runtime,
    scrollRef,
    markScrollMovement
  })

  const handleWorktreeCardDragStart = useCallback(
    (
      event: React.DragEvent<HTMLDivElement>,
      worktreeId: string,
      draggedCopies: DraggedWorktreeCopies
    ) => {
      const draggedIds = draggedCopies.map((copy) => copy.id)
      // Why the row's identity: a selection can hold both same-id copies; the pressed card is the one dragged.
      const worktreeKey =
        event.currentTarget
          .closest<HTMLElement>('[data-worktree-host-identity]')
          ?.getAttribute('data-worktree-host-identity') ??
        uniqueDraggedKeys(draggedCopies.filter((copy) => copy.id === worktreeId))[0]
      const { getWorktreeDragGroups } = ctx
      const sourceGroupKey = worktreeKey
        ? (getWorktreeDragGroups().find((group) => group.worktreeIds.includes(worktreeKey))?.key ??
          null)
        : null
      if (!worktreeKey || !sourceGroupKey) {
        return
      }
      const reorderDraggedCopies = session.getReorderDraggedCopies(draggedCopies)
      const reorderDraggedIds = uniqueDraggedIds(reorderDraggedCopies)
      const reorderDraggedKeys = uniqueDraggedKeys(reorderDraggedCopies)
      const reorderUnitDraggedKeys = session.getReorderUnitDraggedKeys(
        sourceGroupKey,
        reorderDraggedKeys,
        worktreeKey
      )
      const sourceGroupLiftedKeys = session.getSourceGroupLiftedKeys(
        sourceGroupKey,
        reorderDraggedKeys,
        worktreeKey
      )
      const rects = scrollRef.current
        ? session.getRects(sourceGroupKey, reorderUnitDraggedKeys, worktreeKey)
        : []
      const sourceRect = event.currentTarget.getBoundingClientRect()
      session.worktreeDragSessionRef.current = {
        draggingWorktreeId: worktreeKey,
        sourceGroupKey,
        draggedIds,
        pickedCopies: draggedCopies,
        draggedCopies: reorderDraggedCopies,
        reorderDraggedIds,
        reorderDraggedKeys,
        reorderUnitDraggedKeys,
        rects,
        grab: getWorktreeSidebarDragGrab({
          offsetY: event.clientY - sourceRect.top,
          height: sourceRect.height
        }),
        anchor: null
      }
      setWorktreeDragState({
        draggingWorktreeId: worktreeKey,
        liftedWorktreeIds: sourceGroupLiftedKeys,
        sourceGroupKey,
        lineageDropTargetIdentity: null,
        dropIndex: null,
        dropIndicatorY: null,
        previewOffsetsByWorktreeId: EMPTY_WORKTREE_DRAG_PREVIEW_OFFSETS,
        trailingOffset: 0,
        pointerY: null
      })
    },
    [ctx, scrollRef, session, setWorktreeDragState]
  )

  const handleWorktreeDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const dragSession = session.worktreeDragSessionRef.current
      if (!dragSession) {
        return
      }
      nativeLatestPointRef.current = { clientX: event.clientX, clientY: event.clientY }
      startWorktreeNativeAutoscroll()
      if (!session.refreshWorktreeDragSession()) {
        clearWorktreeDrag()
        return
      }
      const target = ctx.getEligibleLineageDropTarget(
        getPointerDropStatusTarget({
          container: event.currentTarget,
          x: event.clientX,
          y: event.clientY
        }),
        dragSession.pickedCopies
      )
      if (target.lineageParentIdentity) {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        setNativeLineageDropTargetIdentity(target.lineageParentIdentity)
        setWorktreeDragState((prev) => clearWorktreeDropPreview(prev, { pointerY: event.clientY }))
        return
      }
      setNativeLineageDropTargetIdentity(null)

      const drop = ctx.computeWorktreeDrop(event.clientY)
      if (!drop) {
        const statusDrop = target.status
          ? ctx.computeWorktreeStatusDrop({
              pointerY: event.clientY,
              status: target.status,
              draggedKeys: dragSession.reorderDraggedKeys
            })
          : null
        if (statusDrop) {
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          setWorktreeDragState((prev) =>
            applyWorktreeDropPreview(prev, statusDrop, { pointerY: event.clientY })
          )
          return
        }
        setWorktreeDragState((prev) => clearWorktreeDropPreview(prev, { pointerY: null }))
        return
      }
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setWorktreeDragState((prev) =>
        applyWorktreeDropPreview(prev, drop, { pointerY: event.clientY })
      )
    },
    [
      clearWorktreeDrag,
      ctx,
      nativeLatestPointRef,
      session,
      setNativeLineageDropTargetIdentity,
      setWorktreeDragState,
      startWorktreeNativeAutoscroll
    ]
  )

  const handleWorktreeDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const dragSession = session.worktreeDragSessionRef.current
      if (!dragSession) {
        return
      }
      if (!session.refreshWorktreeDragSession()) {
        clearWorktreeDrag()
        return
      }
      const boardDropTarget = getWorkspaceKanbanSidebarDropTarget(event.clientX, event.clientY)
      if (boardDropTarget.status || boardDropTarget.isPinDrop) {
        clearWorktreeDrag()
        return
      }

      const container = scrollRef.current
      const target = ctx.getEligibleLineageDropTarget(
        container
          ? getPointerDropStatusTarget({
              container,
              x: event.clientX,
              y: event.clientY
            })
          : NO_WORKTREE_SIDEBAR_DROP_TARGET,
        dragSession.pickedCopies
      )

      if (target.lineageParentIdentity) {
        event.preventDefault()
        event.stopPropagation()
        ctx.commitWorktreeLineageParentDrop(dragSession.pickedCopies, target.lineageParentIdentity)
        clearWorktreeDrag()
        return
      }

      const drop = ctx.computeWorktreeDrop(event.clientY)
      if (!drop) {
        const statusDrop = target.status
          ? ctx.computeWorktreeStatusDrop({
              pointerY: event.clientY,
              status: target.status,
              draggedKeys: dragSession.reorderDraggedKeys
            })
          : null
        if (target.status && statusDrop) {
          event.preventDefault()
          event.stopPropagation()
          ctx.onMoveWorktreesToStatusAtIndex({
            worktreeIds: dragSession.reorderDraggedIds,
            status: target.status,
            dropIndex: statusDrop.dropIndex,
            groups: ctx.getWorktreeDragGroups()
          })
          clearWorktreeDrag()
          return
        }
        clearWorktreeDrag()
        return
      }
      event.preventDefault()
      const rawDropPoint = getWorktreeReorderDropPoint(event, drop, ctx.scrollRef.current)
      const dropPoint =
        ctx.captureParentRetention?.(
          rawDropPoint,
          dragSession.pickedCopies,
          dragSession.sourceGroupKey
        ) ?? rawDropPoint
      ctx.onReorderWorktrees({
        groups: ctx.getWorktreeDragGroups(),
        sourceGroupKey: dragSession.sourceGroupKey,
        draggedKeys: dragSession.reorderDraggedKeys,
        dropIndex: getFullDropIndexForWorktreeDragUnit({
          groups: ctx.getWorktreeDragUnitGroups(),
          sourceGroupKey: dragSession.sourceGroupKey,
          dropIndex: drop.dropIndex
        })
      })
      ctx.clearReorderedWorktreeParents({
        draggedIds: dragSession.draggedIds,
        sourceGroupKey: dragSession.sourceGroupKey,
        pickedCopies: dragSession.pickedCopies,
        dropPoint
      })
      clearWorktreeDrag()
    },
    [clearWorktreeDrag, ctx, scrollRef, session]
  )

  return { handleWorktreeCardDragStart, handleWorktreeDragOver, handleWorktreeDrop }
}
