import { useCallback, useEffect } from 'react'
import type React from 'react'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { hasWorkspaceKanbanSidebarDropBoard } from '../../workspace-board/drag/workspace-kanban-sidebar-drop'
import { useAppStore } from '@/store'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { resolveWorkspaceDragPreviewBadges } from './sidebar-drag-preview-model'
import {
  createSidebarDragPreview,
  isSidebarPointerDragBlocked,
  setSidebarPointerDragDocumentStyles
} from './worktree-sidebar-pointer-drag-dom'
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
import { flushWorktreePointerDragFrame } from './pointer-flush'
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
    worktreePointerDragRef,
    suppressWorktreeClickUntilRef,
    setWorktreeDragState,
    setDragOverStatus,
    setPinDragOver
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
      setDragOverStatus,
      setPinDragOver
    })
  }, [
    ctx,
    onWorkspaceBoardDragPreviewStart,
    setDragOverStatus,
    setPinDragOver,
    setWorktreeDragState,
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

  const startWorktreePointerAutoscroll = useWorktreePointerDragAutoscroll({
    session,
    runtime,
    scrollRef,
    markScrollMovement,
    scheduleWorktreePointerDragFrame
  })

  const beginWorktreePointerDrag = useCallback(
    (drag: WorktreePointerDrag) => {
      const state = useAppStore.getState()
      const badges = resolveWorkspaceDragPreviewBadges({
        pressedKey: drag.worktreeKey,
        draggedCopies: drag.pickedCopies,
        worktrees: getIndexedAllWorktrees(selectWorktreesByRepo(state)),
        repos: state.repos,
        folderWorkspaces: selectFolderWorkspaces(state),
        projectGroups: state.projectGroups
      })
      const { preview, offsetX, offsetY, grabOffsetY, height } = createSidebarDragPreview({
        sourceRow: drag.sourceRow,
        pointerX: drag.currentX,
        pointerY: drag.currentY,
        draggedCount: drag.draggedIds.length,
        pill: { kind: 'workspaces', ...badges, totalCount: drag.pickedCopies.length }
      })
      drag.active = true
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
        // Hit-test the source card’s grab offset so reorder placement stays independent of pill size.
        grab: getWorktreeSidebarDragGrab({ offsetY: grabOffsetY, height }),
        anchor: null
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
      // Folder rows have no reorder group, but can still move between desktop windows.
      const windowOnly =
        !groupKey &&
        Boolean(window.api?.ownership?.dropTarget) &&
        parseWorkspaceKey(worktreeId)?.type === 'folder'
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
        !canPreviewWorkspaceBoardOnDrag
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
