import { useCallback } from 'react'
import type React from 'react'
import { getWorkspaceKanbanSidebarDropTarget } from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import { commitWorktreeNativeDrop } from './native-drop-commit'
import { getPointerDropStatusTarget } from './status-target'
import type { WorktreeDropCommitContext } from './drop-commit-context'
import type { WorktreeDragRuntime } from './use-runtime'
import type { WorktreeDragSession } from './use-session'
import { useWorktreeNativeDragAutoscroll } from './use-native-autoscroll'
import { applyWorktreeDropPreview, clearWorktreeDropPreview } from './row-state'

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
      commitWorktreeNativeDrop(ctx, dragSession, event, { stopsReorder: false })
      clearWorktreeDrag()
    },
    [clearWorktreeDrag, ctx, session]
  )

  return { handleWorktreeDragOver, handleWorktreeDrop }
}
