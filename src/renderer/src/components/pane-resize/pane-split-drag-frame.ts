import { getDraggedSplitRatio, getSecondPaneMinRatioCap } from './pane-split-drag-ratio'

type SplitDragFrameState = {
  scheduleMove: (pos: number) => void
  flushRelease: (pos: number) => void
  finish: (flushQueuedMove: boolean) => number | null
}

/** Coalesces split-divider pointermove layout and ARIA writes to one animation frame. */
export function createSplitDragFrameState(options: {
  handle: HTMLDivElement
  container: HTMLElement
  firstPane: HTMLElement
  secondPane: HTMLElement
  isHorizontal: boolean
  secondPaneMinWidth: number | undefined
  startRect: DOMRect
  handleSize: number
  startPos: number
  startRatio: number
}): SplitDragFrameState {
  const {
    handle,
    container,
    firstPane,
    secondPane,
    isHorizontal,
    secondPaneMinWidth,
    startRect,
    handleSize,
    startPos,
    startRatio
  } = options
  const startContainerPos = isHorizontal ? startRect.left : startRect.top
  const startAvailablePx = (isHorizontal ? startRect.width : startRect.height) - handleSize
  let draggedRatio: number | null = null
  let lastAppliedRatio: number | null = null
  let lastAriaValueNow = handle.getAttribute('aria-valuenow')
  let hasMoved = false
  let pendingPos: number | null = null
  let frameId: number | null = null
  let finished = false

  const applyPos = (pos: number): void => {
    // Why: read the container once per frame so a mid-drag move or resize keeps the seam under the pointer.
    const rect = container.getBoundingClientRect()
    const availablePx = (isHorizontal ? rect.width : rect.height) - handleSize
    const dragged = getDraggedSplitRatio({
      startRatio,
      startPos,
      pos,
      startContainerPos,
      containerPos: isHorizontal ? rect.left : rect.top,
      startAvailablePx,
      availablePx
    })
    if (dragged === null) {
      return
    }
    const clamped =
      secondPaneMinWidth === undefined
        ? dragged
        : Math.min(dragged, getSecondPaneMinRatioCap(secondPaneMinWidth, availablePx))
    draggedRatio = clamped
    const nextValueNow = String(Math.round(clamped * 100))
    if (nextValueNow !== lastAriaValueNow) {
      lastAriaValueNow = nextValueNow
      // The read-out follows the drag only when the rounded percent changes; the store commits on release.
      handle.setAttribute('aria-valuenow', nextValueNow)
      handle.setAttribute('aria-valuetext', `${nextValueNow}%`)
    }
    if (clamped !== lastAppliedRatio) {
      lastAppliedRatio = clamped
      // Write pane styles once per frame instead of every raw pointermove; commit to the store on release.
      firstPane.style.flex = `${clamped} 1 0%`
      secondPane.style.flex = `${1 - clamped} 1 0%`
    }
  }

  const cancelFrame = (): void => {
    if (frameId !== null) {
      window.cancelAnimationFrame(frameId)
      frameId = null
    }
  }

  const flushFrame = (): void => {
    frameId = null
    if (finished || pendingPos === null) {
      return
    }
    const pos = pendingPos
    pendingPos = null
    applyPos(pos)
  }

  return {
    scheduleMove(pos) {
      if (finished) {
        return
      }
      hasMoved = true
      pendingPos = pos
      if (frameId === null) {
        frameId = window.requestAnimationFrame(flushFrame)
      }
    },
    flushRelease(pos) {
      if (finished || !hasMoved) {
        return
      }
      cancelFrame()
      pendingPos = null
      applyPos(pos)
    },
    finish(flushQueuedMove) {
      if (finished) {
        return draggedRatio
      }
      finished = true
      cancelFrame()
      const queuedPos = pendingPos
      pendingPos = null
      if (flushQueuedMove && queuedPos !== null) {
        applyPos(queuedPos)
      }
      return draggedRatio
    }
  }
}
