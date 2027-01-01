import type React from 'react'
import { getAreaSelectionCardRects } from './workspace-kanban-area-selection-card-rects'
import {
  getAreaSelectionAutoScrollDelta,
  getAreaSelectionCardIds,
  getAreaSelectionRect,
  getAreaSelectionScrollContainer,
  getAreaSelectionScrollStartContentYByElement,
  setOverlayRect,
  updatePreviewSelection
} from './workspace-kanban-area-selection-dom'
import {
  AREA_SELECTION_DRAG_THRESHOLD,
  type AreaSelectionDragState
} from './workspace-kanban-area-selection-state'

/** A drag that has not moved yet; the modifier pressed now decides whether it adds to the selection. */
export function beginAreaSelectionDrag(
  event: React.PointerEvent<HTMLDivElement>,
  board: HTMLElement,
  selection: { ids: ReadonlySet<string>; anchorId: string | null }
): AreaSelectionDragState {
  const isMac = navigator.userAgent.includes('Mac')
  const additive =
    event.shiftKey || (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  return {
    startX: event.clientX,
    startY: event.clientY,
    currentX: event.clientX,
    currentY: event.clientY,
    additive,
    baseSelectedIds: new Set(selection.ids),
    baseAnchorId: selection.anchorId,
    boardRect: board.getBoundingClientRect(),
    cardRects: getAreaSelectionCardRects(board),
    scrollStartContentYByElement: getAreaSelectionScrollStartContentYByElement(
      board,
      event.clientY
    ),
    previewIds: new Set(),
    finalAreaIds: [],
    started: false,
    frameId: null,
    scrollFrameId: null
  }
}

export function measureAreaSelectionCards(state: AreaSelectionDragState, board: HTMLElement): void {
  state.boardRect = board.getBoundingClientRect()
  state.cardRects = getAreaSelectionCardRects(board)
}

/** Draws the marquee and previews the cards it covers, once the pointer has moved far enough. */
export function showAreaSelection(
  state: AreaSelectionDragState,
  board: HTMLElement | null,
  overlay: HTMLElement | null
): void {
  const deltaX = state.currentX - state.startX
  const deltaY = state.currentY - state.startY
  if (!state.started && Math.hypot(deltaX, deltaY) < AREA_SELECTION_DRAG_THRESHOLD) {
    return
  }
  state.started = true

  // Deferred card mounting needs fresh virtual layout before any scroll event occurs.
  if (state.cardRects.length === 0 && board) {
    measureAreaSelectionCards(state, board)
    state.scrollStartContentYByElement = getAreaSelectionScrollStartContentYByElement(
      board,
      state.startY
    )
  }

  const viewportRect = getAreaSelectionRect(
    state.startX,
    state.startY,
    state.currentX,
    state.currentY
  )
  const clippedLeft = Math.max(viewportRect.left, state.boardRect.left)
  const clippedTop = Math.max(viewportRect.top, state.boardRect.top)
  const clippedRight = Math.min(viewportRect.left + viewportRect.width, state.boardRect.right)
  const clippedBottom = Math.min(viewportRect.top + viewportRect.height, state.boardRect.bottom)

  if (clippedRight <= clippedLeft || clippedBottom <= clippedTop) {
    setOverlayRect(overlay, null)
    previewAreaCards(state, [])
    return
  }

  setOverlayRect(overlay, {
    left: clippedLeft - state.boardRect.left,
    top: clippedTop - state.boardRect.top,
    width: clippedRight - clippedLeft,
    height: clippedBottom - clippedTop
  })
  previewAreaCards(
    state,
    getAreaSelectionCardIds(state.cardRects, viewportRect, {
      scrollStartContentYByElement: state.scrollStartContentYByElement,
      currentY: state.currentY
    })
  )
}

function previewAreaCards(state: AreaSelectionDragState, areaIds: string[]): void {
  state.finalAreaIds = areaIds
  updatePreviewSelection(
    state.cardRects,
    state.previewIds,
    state.baseSelectedIds,
    state.additive,
    areaIds
  )
}

/** Scrolls the lane whose top or bottom edge the pointer is near; false when nothing moved. */
export function scrollLaneNearAreaSelectionPointer(
  state: AreaSelectionDragState,
  board: HTMLElement
): boolean {
  const scrollContainer = getAreaSelectionScrollContainer(board, state.currentX, state.currentY)
  if (!scrollContainer) {
    return false
  }
  const rect = scrollContainer.getBoundingClientRect()
  const scrollDelta = getAreaSelectionAutoScrollDelta({
    pointerY: state.currentY,
    containerTop: rect.top,
    containerBottom: rect.bottom,
    scrollTop: scrollContainer.scrollTop,
    scrollHeight: scrollContainer.scrollHeight,
    clientHeight: scrollContainer.clientHeight
  })
  if (scrollDelta === 0) {
    return false
  }
  scrollContainer.scrollTop += scrollDelta
  return true
}

export function cancelAreaSelectionFrames(state: AreaSelectionDragState): void {
  if (state.frameId !== null) {
    window.cancelAnimationFrame(state.frameId)
    state.frameId = null
  }
  if (state.scrollFrameId !== null) {
    window.cancelAnimationFrame(state.scrollFrameId)
    state.scrollFrameId = null
  }
}
