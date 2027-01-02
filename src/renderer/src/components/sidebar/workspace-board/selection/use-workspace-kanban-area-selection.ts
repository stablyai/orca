import React, { useCallback, useEffect, useRef } from 'react'
import {
  clearPreviewSelection,
  isScrollbarPointerDown,
  setOverlayRect,
  shouldIgnoreAreaSelectionStart
} from './workspace-kanban-area-selection-dom'
import {
  beginAreaSelectionDrag,
  cancelAreaSelectionFrames,
  measureAreaSelectionCards,
  scrollLaneNearAreaSelectionPointer,
  showAreaSelection
} from './workspace-kanban-area-selection-drag'
import {
  shouldCommitWorkspaceKanbanAreaSelection,
  type AreaSelectionDragState,
  type UseWorkspaceKanbanAreaSelectionParams
} from './workspace-kanban-area-selection-state'

export function useWorkspaceKanbanAreaSelection({
  open,
  boardRef,
  overlayRef,
  selectedWorktreeIds,
  selectionAnchorId,
  updateSelectionForArea
}: UseWorkspaceKanbanAreaSelectionParams): {
  handleAreaSelectionPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void
} {
  const dragRef = useRef<AreaSelectionDragState | null>(null)
  const updateSelectionForAreaRef = useRef(updateSelectionForArea)

  // Stable pointer handlers must read the latest selection updater before the next event.
  updateSelectionForAreaRef.current = updateSelectionForArea

  const cancelAreaSelectionDrag = useCallback(() => {
    const state = dragRef.current
    if (state) {
      cancelAreaSelectionFrames(state)
      clearPreviewSelection(state.cardRects, state.previewIds)
    }
    dragRef.current = null
    setOverlayRect(overlayRef.current, null)
  }, [overlayRef])

  const flushAreaSelectionDrag = useCallback(() => {
    const state = dragRef.current
    if (!state) {
      return
    }

    state.frameId = null
    showAreaSelection(state, boardRef.current, overlayRef.current)
  }, [boardRef, overlayRef])

  const refreshAreaSelectionMeasurements = useCallback(() => {
    const state = dragRef.current
    const board = boardRef.current
    if (!state || !board) {
      return
    }

    clearPreviewSelection(state.cardRects, state.previewIds)
    measureAreaSelectionCards(state, board)
  }, [boardRef])

  const scheduleAreaSelectionDragFlush = useCallback(() => {
    const state = dragRef.current
    if (!state || state.frameId !== null) {
      return
    }
    // Keep marquee movement imperative and frame-throttled to avoid rerendering every card per event.
    state.frameId = window.requestAnimationFrame(flushAreaSelectionDrag)
  }, [flushAreaSelectionDrag])

  const runAreaSelectionAutoScroll = useCallback(() => {
    const state = dragRef.current
    const board = boardRef.current
    if (!state || !board) {
      return
    }

    state.scrollFrameId = null
    if (!scrollLaneNearAreaSelectionPointer(state, board)) {
      return
    }
    refreshAreaSelectionMeasurements()
    scheduleAreaSelectionDragFlush()
    state.scrollFrameId = window.requestAnimationFrame(runAreaSelectionAutoScroll)
  }, [boardRef, refreshAreaSelectionMeasurements, scheduleAreaSelectionDragFlush])

  const scheduleAreaSelectionAutoScroll = useCallback(() => {
    const state = dragRef.current
    if (!state || state.scrollFrameId !== null) {
      return
    }
    state.scrollFrameId = window.requestAnimationFrame(runAreaSelectionAutoScroll)
  }, [runAreaSelectionAutoScroll])

  const finishAreaSelectionDrag = useCallback(
    (event: Pick<PointerEvent, 'clientX' | 'clientY'>) => {
      const state = dragRef.current
      if (!state) {
        return
      }
      state.currentX = event.clientX
      state.currentY = event.clientY
      cancelAreaSelectionFrames(state)
      refreshAreaSelectionMeasurements()
      flushAreaSelectionDrag()
      if (shouldCommitWorkspaceKanbanAreaSelection(state)) {
        updateSelectionForAreaRef.current(
          state.finalAreaIds,
          state.additive,
          state.baseSelectedIds,
          state.baseAnchorId
        )
      }
      clearPreviewSelection(state.cardRects, state.previewIds)
      dragRef.current = null
      setOverlayRect(overlayRef.current, null)
    },
    [flushAreaSelectionDrag, overlayRef, refreshAreaSelectionMeasurements]
  )

  const handleAreaSelectionPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (
        event.button !== 0 ||
        event.pointerType === 'touch' ||
        isScrollbarPointerDown(event.nativeEvent) ||
        shouldIgnoreAreaSelectionStart(event.target)
      ) {
        return
      }

      const board = boardRef.current
      if (!board) {
        return
      }
      cancelAreaSelectionDrag()
      dragRef.current = beginAreaSelectionDrag(event, board, {
        ids: selectedWorktreeIds,
        anchorId: selectionAnchorId
      })
      event.preventDefault()
    },
    [boardRef, cancelAreaSelectionDrag, selectedWorktreeIds, selectionAnchorId]
  )

  useEffect(() => {
    if (!open) {
      cancelAreaSelectionDrag()
      return
    }

    const handlePointerMove = (event: PointerEvent): void => {
      const state = dragRef.current
      if (!state) {
        return
      }
      if ((event.buttons & 1) === 0) {
        finishAreaSelectionDrag({ clientX: state.currentX, clientY: state.currentY })
        return
      }
      state.currentX = event.clientX
      state.currentY = event.clientY
      event.preventDefault()
      scheduleAreaSelectionDragFlush()
      scheduleAreaSelectionAutoScroll()
    }

    const handlePointerUp = (event: PointerEvent): void => {
      if (!dragRef.current) {
        return
      }
      event.preventDefault()
      finishAreaSelectionDrag(event)
    }

    const handleBlur = (): void => {
      cancelAreaSelectionDrag()
    }

    const handleScroll = (event: Event): void => {
      const state = dragRef.current
      if (!state) {
        return
      }
      const board = boardRef.current
      const target = event.target
      if (board && target instanceof Node && !board.contains(target)) {
        return
      }
      // Lane scrolling moves card viewport rects; refresh them before the next hit-test.
      refreshAreaSelectionMeasurements()
      scheduleAreaSelectionDragFlush()
    }

    document.addEventListener('pointermove', handlePointerMove, true)
    document.addEventListener('pointerup', handlePointerUp, true)
    document.addEventListener('pointercancel', handlePointerUp, true)
    document.addEventListener('scroll', handleScroll, true)
    window.addEventListener('blur', handleBlur)
    return () => {
      document.removeEventListener('pointermove', handlePointerMove, true)
      document.removeEventListener('pointerup', handlePointerUp, true)
      document.removeEventListener('pointercancel', handlePointerUp, true)
      document.removeEventListener('scroll', handleScroll, true)
      window.removeEventListener('blur', handleBlur)
      cancelAreaSelectionDrag()
    }
  }, [
    boardRef,
    cancelAreaSelectionDrag,
    finishAreaSelectionDrag,
    open,
    refreshAreaSelectionMeasurements,
    scheduleAreaSelectionAutoScroll,
    scheduleAreaSelectionDragFlush
  ])

  return { handleAreaSelectionPointerDown }
}
