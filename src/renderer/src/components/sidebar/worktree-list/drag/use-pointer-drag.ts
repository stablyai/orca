import { useCallback, useEffect, useLayoutEffect } from 'react'
import type React from 'react'
import type { Worktree } from '#shared/worktree/types'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { hasWorkspaceKanbanSidebarDropBoard } from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import {
  createSidebarDragPreview,
  isSidebarPointerDragBlocked,
  setSidebarPointerDragDocumentStyles
} from '@/lib/dom/worktree-sidebar-pointer-drag-dom'
import { getWorktreeSidebarDragGrab } from './worktree-sidebar-drag-geometry'
import { NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK } from './drop-commit-context'
import type {
  ShouldShowWorkspaceBoardDropIndicator,
  WorktreeDropCommitContext,
  WorktreeStatusDropAtIndexArgs
} from './drop-commit-context'
import type { WorktreeDragRuntime } from './use-runtime'
import type { WorktreeDragSession } from './use-session'
import { useWorktreePointerDragAutoscroll } from './use-pointer-autoscroll'
import { useWorktreePointerDragWindowEvents } from './use-pointer-window-events'
import type { WorktreeLift } from './lifted-workspace-rows'
import { flushWorktreePointerDragFrame } from './pointer-flush'
import { hasOtherTagDropTarget } from './tag-target'
import { isMultiCardDrag } from './status-target'
import { EMPTY_WORKTREE_DRAG_PREVIEW_OFFSETS, type WorktreePointerDrag } from './row-state'
import {
  draggedWorktreeCopiesOf,
  uniqueDraggedIds,
  uniqueDraggedKeys
} from './dragged-worktree-copies'

export function useWorktreePointerDrag(args: {
  ctx: WorktreeDropCommitContext
  session: WorktreeDragSession
  runtime: WorktreeDragRuntime
  worktreeLift: WorktreeLift | null
  scrollRef: React.RefObject<HTMLDivElement | null>
  markScrollMovement: () => void
  selectedWorktreeIds: ReadonlySet<string>
  selectedWorktrees: readonly Worktree[]
  workspaceBoardOpen: boolean
  onWorkspaceBoardDragPreviewStart: () => void
  onWorkspaceBoardDragPreviewCommit: () => void
  onDropWorktreesOnWorkspaceBoard: (dropArgs: WorktreeStatusDropAtIndexArgs) => void
  shouldShowWorkspaceBoardDropIndicator: ShouldShowWorkspaceBoardDropIndicator
}) {
  const {
    ctx,
    session,
    runtime,
    worktreeLift,
    scrollRef,
    markScrollMovement,
    selectedWorktreeIds,
    selectedWorktrees,
    workspaceBoardOpen,
    onWorkspaceBoardDragPreviewStart,
    onWorkspaceBoardDragPreviewCommit,
    onDropWorktreesOnWorkspaceBoard,
    shouldShowWorkspaceBoardDropIndicator
  } = args
  const {
    dropHighlight,
    worktreePointerDragRef,
    suppressWorktreeClickUntilRef,
    setWorktreeDragState,
    setWorktreeLift,
    setDragOverStatus,
    setPinDragOver,
    setDragOverTagSection
  } = runtime

  const flushWorktreePointerDrag = useCallback(() => {
    const drag = worktreePointerDragRef.current
    if (!drag) {
      return
    }
    flushWorktreePointerDragFrame({
      drag,
      ctx,
      workspaceBoardOpen,
      onWorkspaceBoardDragPreviewStart,
      shouldShowWorkspaceBoardDropIndicator,
      setWorktreeDragState,
      setWorktreeLift,
      setDragOverStatus,
      setPinDragOver,
      setDragOverTagSection,
      onPlaced: dropHighlight.nestingChanged
    })
  }, [
    ctx,
    dropHighlight,
    onWorkspaceBoardDragPreviewStart,
    setDragOverStatus,
    setDragOverTagSection,
    setPinDragOver,
    setWorktreeDragState,
    setWorktreeLift,
    shouldShowWorkspaceBoardDropIndicator,
    workspaceBoardOpen,
    worktreePointerDragRef
  ])

  const scheduleWorktreePointerDragFrame = useCallback(
    (drag: WorktreePointerDrag) => {
      if (drag.frameId !== null) {
        return
      }
      drag.frameId = window.requestAnimationFrame(flushWorktreePointerDrag)
    },
    [flushWorktreePointerDrag]
  )

  // Rows leaving or returning scroll the list, but nothing moved under the pointer.
  useLayoutEffect(() => {
    const { start, heldTarget } = worktreePointerDragRef.current ?? {}
    for (const place of [start, heldTarget]) {
      if (place && scrollRef.current) {
        place.scrollTop = scrollRef.current.scrollTop
      }
    }
  }, [scrollRef, worktreeLift, worktreePointerDragRef])

  // The gap and the drop follow the slots as they stand once the picked-up rows have left.
  useLayoutEffect(() => {
    const drag = worktreePointerDragRef.current
    if (worktreeLift && drag?.active) {
      scheduleWorktreePointerDragFrame(drag)
    }
  }, [scheduleWorktreePointerDragFrame, worktreeLift, worktreePointerDragRef])

  const startWorktreePointerAutoscroll = useWorktreePointerDragAutoscroll({
    session,
    runtime,
    scrollRef,
    markScrollMovement,
    scheduleWorktreePointerDragFrame
  })

  const beginWorktreePointerDrag = useCallback(
    (drag: WorktreePointerDrag) => {
      const lifted = createSidebarDragPreview({
        sourceRow: drag.sourceRow,
        card: drag.sourceRow.querySelector<HTMLElement>('[data-worktree-card-surface]'),
        pointerX: drag.currentX,
        pointerY: drag.currentY,
        draggedCount: drag.draggedIds.length
      })
      const { preview, offsetX, offsetY, height } = lifted
      drag.active = true
      drag.lifted = lifted
      drag.preview = preview
      drag.previewOffsetX = offsetX
      drag.previewOffsetY = offsetY
      suppressWorktreeClickUntilRef.current = window.performance.now() + 500
      setSidebarPointerDragDocumentStyles(true)
      session.worktreeDragSessionRef.current = {
        draggingWorktreeId: drag.worktreeKey,
        sourceGroupKey: drag.sourceGroupKey,
        draggedIds: drag.draggedIds,
        pickedCopies: drag.pickedCopies,
        draggedCopies: drag.draggedCopies,
        reorderDraggedIds: drag.reorderDraggedIds,
        reorderDraggedKeys: drag.reorderDraggedKeys,
        reorderUnitDraggedKeys: drag.reorderUnitDraggedKeys,
        rects: drag.rects,
        // Hit-test the floating card’s visual offset rather than the raw pointer.
        grab: getWorktreeSidebarDragGrab({ offsetY, height }),
        anchor: null,
        lifts: isMultiCardDrag(drag)
      }
      setWorktreeDragState({
        draggingWorktreeId: drag.worktreeKey,
        sourceGroupKey: drag.sourceGroupKey,
        lineageDropTargetIdentity: null,
        dropIndex: null,
        dropIndicatorY: null,
        previewOffsetsByWorktreeId: EMPTY_WORKTREE_DRAG_PREVIEW_OFFSETS,
        pointerY: drag.currentY
      })
      if (!drag.windowOnly) {
        startWorktreePointerAutoscroll()
      }
      scheduleWorktreePointerDragFrame(drag)
    },
    [
      scheduleWorktreePointerDragFrame,
      session,
      setWorktreeDragState,
      startWorktreePointerAutoscroll,
      suppressWorktreeClickUntilRef
    ]
  )

  const handleWorktreeRowPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>, worktree: Worktree, rowKey: string) => {
      const worktreeId = worktree.id
      if (event.button !== 0 || event.pointerType === 'touch') {
        return
      }
      const sourceRow = event.currentTarget
      if (isSidebarPointerDragBlocked(event.target, sourceRow)) {
        return
      }
      const groupKey = session.groupKeyByRowKey.get(rowKey)
      // Folder rows and pinned copies have no reorder group, but can still move between desktop windows.
      const windowOnly = !groupKey && Boolean(window.api?.ownership?.dropTarget)
      const sourceGroupKey = windowOnly ? rowKey : groupKey
      const container = scrollRef.current
      if (!sourceGroupKey || !container) {
        return
      }
      const worktreeKey = getWorktreeHostIdentity(worktree)
      const rects = session.getRects(sourceGroupKey, [], worktreeKey)
      const canPreviewWorkspaceBoardOnDrag =
        !workspaceBoardOpen &&
        onWorkspaceBoardDragPreviewStart !== NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK
      if (
        !session.hasSidebarDropTarget(sourceGroupKey) &&
        !hasWorkspaceKanbanSidebarDropBoard() &&
        !window.api?.ownership?.dropTarget &&
        !canPreviewWorkspaceBoardOnDrag &&
        !hasOtherTagDropTarget(container, sourceGroupKey)
      ) {
        return
      }
      const draggedCopies = draggedWorktreeCopiesOf(
        worktree,
        selectedWorktrees,
        selectedWorktreeIds.has(getWorktreeHostIdentity(worktree)) && selectedWorktrees.length > 1
      )
      const draggedIds = draggedCopies.map((copy) => copy.id)
      const reorderDraggedCopies = session.getReorderDraggedCopies(draggedCopies)
      const reorderDraggedIds = uniqueDraggedIds(reorderDraggedCopies)
      const reorderDraggedKeys = uniqueDraggedKeys(reorderDraggedCopies)
      const reorderUnitDraggedKeys = session.getReorderUnitDraggedKeys(
        sourceGroupKey,
        reorderDraggedKeys,
        worktreeKey
      )
      worktreePointerDragRef.current = {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        aliasedPointerId: null,
        ignoredPenPointerIds: new Set(),
        sourceRow,
        windowOnly,
        startX: event.clientX,
        startY: event.clientY,
        start: { y: event.clientY, scrollTop: container.scrollTop, scrolled: 0 },
        currentX: event.clientX,
        currentY: event.clientY,
        worktreeId,
        worktreeKey,
        draggedIds,
        pickedCopies: draggedCopies,
        draggedCopies: reorderDraggedCopies,
        reorderDraggedIds,
        reorderDraggedKeys,
        reorderUnitDraggedKeys,
        sourceGroupKey,
        rects,
        active: false,
        preview: null,
        previewOffsetX: 0,
        previewOffsetY: 0,
        workspaceBoardDragPreviewRequested: false,
        frameId: null,
        reorderIntent: null,
        latestBoardDropTarget: null,
        latestStatusDropTarget: null
      }
    },
    [
      onWorkspaceBoardDragPreviewStart,
      scrollRef,
      selectedWorktreeIds,
      selectedWorktrees,
      session,
      workspaceBoardOpen,
      worktreePointerDragRef
    ]
  )

  const handleWorktreeRowClickCapture = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (window.performance.now() >= suppressWorktreeClickUntilRef.current) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
    },
    [suppressWorktreeClickUntilRef]
  )

  useWorktreePointerDragWindowEvents({
    ctx,
    runtime,
    beginWorktreePointerDrag,
    scheduleWorktreePointerDragFrame,
    onWorkspaceBoardDragPreviewCommit,
    onDropWorktreesOnWorkspaceBoard
  })

  useEffect(() => {
    const handleClick = (event: MouseEvent): void => {
      if (window.performance.now() >= suppressWorktreeClickUntilRef.current) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
    }

    document.addEventListener('click', handleClick, true)
    return () => document.removeEventListener('click', handleClick, true)
  }, [suppressWorktreeClickUntilRef])

  return { handleWorktreeRowPointerDown, handleWorktreeRowClickCapture }
}
