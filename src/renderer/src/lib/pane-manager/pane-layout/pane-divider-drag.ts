import { holdPtyResizesForPaneSubtrees } from './pane-pty-resize-hold'
import { readSplitRatio } from './pane-split-ratio'
import {
  equalizePaneSplitSizes,
  findPaneChildren,
  findSameAxisRunRoot,
  getSplitDirection
} from './pane-tree-equalization'

export type DividerCallbacks = {
  refitPanesUnder: (el: HTMLElement) => void
  onLayoutChanged?: () => void
  onDragActiveChange?: (active: boolean) => void
  /** A user's divider drag or reset ended; runs after `onLayoutChanged`. */
  onDividerRatiosCommitted?: () => void
}

type DividerFlexFrameScheduler = {
  schedule: (prevFlex: number, nextFlex: number) => void
  flush: () => void
  cancel: () => void
}

const MIN_PANE_SIZE = 50
const dividerDragCleanups = new WeakMap<HTMLElement, () => void>()

function getMinimumPaneExtent(pane: HTMLElement, direction: 'vertical' | 'horizontal'): number {
  if (!pane.classList.contains('pane-split')) {
    return MIN_PANE_SIZE
  }
  const [first, second] = findPaneChildren(pane)
  if (!first || !second) {
    return MIN_PANE_SIZE
  }

  const firstMinimum = getMinimumPaneExtent(first, direction)
  const secondMinimum = getMinimumPaneExtent(second, direction)
  if (getSplitDirection(pane) !== direction) {
    return Math.max(firstMinimum, secondMinimum)
  }

  const ratio = readSplitRatio(first, second)
  const dividerRect = first.nextElementSibling?.getBoundingClientRect()
  const thickness = (direction === 'vertical' ? dividerRect?.width : dividerRect?.height) ?? 0
  return thickness + Math.max(firstMinimum / ratio, secondMinimum / (1 - ratio))
}

export function createDividerFlexFrameScheduler({
  apply,
  requestFrame = requestAnimationFrame,
  cancelFrame = cancelAnimationFrame
}: {
  apply: (prevFlex: number, nextFlex: number) => void
  requestFrame?: (callback: FrameRequestCallback) => number
  cancelFrame?: (handle: number) => void
}): DividerFlexFrameScheduler {
  let frameId: number | null = null
  let pending: { prevFlex: number; nextFlex: number } | null = null

  const applyPending = (): void => {
    frameId = null
    const next = pending
    pending = null
    if (!next) {
      return
    }
    apply(next.prevFlex, next.nextFlex)
  }

  return {
    schedule(prevFlex, nextFlex) {
      pending = { prevFlex, nextFlex }
      if (frameId !== null) {
        return
      }
      frameId = requestFrame(applyPending)
    },
    flush() {
      if (frameId !== null) {
        cancelFrame(frameId)
        frameId = null
      }
      applyPending()
    },
    cancel() {
      if (frameId !== null) {
        cancelFrame(frameId)
        frameId = null
      }
      pending = null
    }
  }
}

export function attachDividerDrag(
  divider: HTMLElement,
  isVertical: boolean,
  callbacks: DividerCallbacks
): void {
  let dragging = false
  let didMove = false
  let startPos = 0
  let prevFlex = 0
  let totalSize = 0
  let minPrev = 0
  let maxPrev = 0
  let prevEl: HTMLElement | null = null
  let nextEl: HTMLElement | null = null
  let prevInitialFlex = ''
  let nextInitialFlex = ''
  let activePointerId: number | null = null
  let activePointerType: string | null = null
  let releasePtyResizeHold: { flush: () => void; cancel: () => void } | null = null
  let windowListenersAttached = false
  const flexScheduler = createDividerFlexFrameScheduler({
    apply: (newPrev, newNext) => {
      if (!prevEl || !nextEl) {
        return
      }
      prevEl.style.flex = `${newPrev} 1 0%`
      nextEl.style.flex = `${newNext} 1 0%`
    }
  })

  const addWindowListeners = (): void => {
    if (windowListenersAttached || typeof window === 'undefined') {
      return
    }
    // Chromium can lose capture with button held; retain window ownership until up/cancel/blur.
    windowListenersAttached = true
    window.addEventListener('pointermove', onPointerMove, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerCancel, true)
    // Not capture: a capturing window listener also hears element blurs inside the window.
    window.addEventListener('blur', onWindowBlur)
  }

  const removeWindowListeners = (): void => {
    if (!windowListenersAttached || typeof window === 'undefined') {
      return
    }
    windowListenersAttached = false
    window.removeEventListener('pointermove', onPointerMove, true)
    window.removeEventListener('pointerup', onPointerUp, true)
    window.removeEventListener('pointercancel', onPointerCancel, true)
    window.removeEventListener('blur', onWindowBlur)
  }

  const releasePointerCaptureIfHeld = (pointerId: number | null): void => {
    if (pointerId === null) {
      return
    }
    try {
      if (divider.hasPointerCapture(pointerId)) {
        divider.releasePointerCapture(pointerId)
      }
    } catch {
      // Best effort: capture may already be gone after crossing native chrome/webviews.
    }
  }

  const finishActiveDrag = (commitLayout: boolean): void => {
    if (!dragging) {
      removeWindowListeners()
      releasePointerCaptureIfHeld(activePointerId)
      activePointerId = null
      activePointerType = null
      return
    }

    const pointerId = activePointerId
    dragging = false
    activePointerId = null
    activePointerType = null
    removeWindowListeners()

    if (commitLayout) {
      flexScheduler.flush()
    } else {
      flexScheduler.cancel()
      if (didMove && prevEl && nextEl) {
        prevEl.style.flex = prevInitialFlex
        nextEl.style.flex = nextInitialFlex
      }
    }

    releasePointerCaptureIfHeld(pointerId)
    divider.classList.remove('is-dragging')
    callbacks.onDragActiveChange?.(false)

    const shouldRefit = didMove || commitLayout
    if (shouldRefit && prevEl) {
      callbacks.refitPanesUnder(prevEl)
    }
    if (shouldRefit && nextEl) {
      callbacks.refitPanesUnder(nextEl)
    }
    if (commitLayout && shouldRefit) {
      releasePtyResizeHold?.flush()
    } else {
      releasePtyResizeHold?.cancel()
    }
    releasePtyResizeHold = null
    prevEl = null
    nextEl = null
    prevInitialFlex = ''
    nextInitialFlex = ''

    if (didMove && commitLayout) {
      callbacks.onLayoutChanged?.()
      callbacks.onDividerRatiosCommitted?.()
    }
    didMove = false
  }

  const onPointerDown = (e: PointerEvent): void => {
    e.preventDefault()
    flexScheduler.cancel()
    finishActiveDrag(false)
    const previousPane = divider.previousElementSibling as HTMLElement | null
    const nextPane = divider.nextElementSibling as HTMLElement | null
    if (!previousPane || !nextPane) {
      return
    }

    const prevRect = previousPane.getBoundingClientRect()
    const nextRect = nextPane.getBoundingClientRect()
    const prevSize = isVertical ? prevRect.width : prevRect.height
    const nextSize = isVertical ? nextRect.width : nextRect.height
    const measuredTotalSize = prevSize + nextSize
    if (!Number.isFinite(measuredTotalSize) || measuredTotalSize <= 0) {
      return
    }

    const direction = isVertical ? 'vertical' : 'horizontal'
    const prevMinimum = getMinimumPaneExtent(previousPane, direction)
    const nextMinimum = getMinimumPaneExtent(nextPane, direction)
    if (prevMinimum + nextMinimum > measuredTotalSize) {
      // Without room for every nested pane, keep the divider free to move both ways.
      minPrev = Math.min(MIN_PANE_SIZE, measuredTotalSize / 2)
      maxPrev = measuredTotalSize - minPrev
    } else {
      // A nested side already below its minimum must not jump when the drag starts.
      minPrev = Math.max(MIN_PANE_SIZE, Math.min(prevMinimum, prevSize))
      maxPrev = measuredTotalSize - Math.max(MIN_PANE_SIZE, Math.min(nextMinimum, nextSize))
    }

    divider.setPointerCapture(e.pointerId)
    activePointerId = e.pointerId
    activePointerType = e.pointerType
    divider.classList.add('is-dragging')
    dragging = true
    didMove = false
    callbacks.onDragActiveChange?.(true)
    addWindowListeners()

    startPos = isVertical ? e.clientX : e.clientY
    prevEl = previousPane
    nextEl = nextPane
    prevInitialFlex = prevEl.style.flex
    nextInitialFlex = nextEl.style.flex

    // Fit xterm during drag but send only final PTY size; each SIGWINCH makes shells redraw prompts.
    releasePtyResizeHold = holdPtyResizesForPaneSubtrees([prevEl, nextEl])

    totalSize = measuredTotalSize
    prevFlex = prevSize
  }

  // WSLg can change mouse press into pen motion with another ID; permit foreign primary mouse/pen takeover, never cross touch/non-touch ownership.
  const isActiveDragPointer = (e: PointerEvent): boolean =>
    e.pointerId === activePointerId ||
    (e.isPrimary && e.pointerType !== 'touch' && activePointerType !== 'touch')

  const onPointerMove = (e: PointerEvent): void => {
    if (!dragging || !isActiveDragPointer(e) || !prevEl || !nextEl) {
      return
    }
    didMove = true

    const currentPos = isVertical ? e.clientX : e.clientY
    const delta = currentPos - startPos

    const newPrev = Math.min(Math.max(prevFlex + delta, minPrev), maxPrev)
    const newNext = totalSize - newPrev

    // Coalesce flex writes to one reflow per frame when pointer motion outruns paint.
    flexScheduler.schedule(newPrev, newNext)
  }

  const onPointerUp = (e: PointerEvent): void => {
    if (isActiveDragPointer(e)) {
      finishActiveDrag(true)
    }
  }

  const onDoubleClick = (): void => {
    const split = divider.parentElement
    const runRoot = split && findSameAxisRunRoot(split)
    if (!runRoot || !equalizePaneSplitSizes(runRoot, getSplitDirection(runRoot))) {
      return
    }

    callbacks.refitPanesUnder(runRoot)
    callbacks.onLayoutChanged?.()
    callbacks.onDividerRatiosCommitted?.()
  }

  const onPointerCancel = (e: PointerEvent): void => {
    if (isActiveDragPointer(e)) {
      finishActiveDrag(false)
    }
  }

  const onWindowBlur = (): void => {
    finishActiveDrag(false)
  }

  divider.addEventListener('pointerdown', onPointerDown)
  divider.addEventListener('pointermove', onPointerMove)
  divider.addEventListener('pointerup', onPointerUp)
  divider.addEventListener('pointercancel', onPointerCancel)
  divider.addEventListener('dblclick', onDoubleClick)
  dividerDragCleanups.set(divider, () => {
    finishActiveDrag(false)
    divider.removeEventListener('pointerdown', onPointerDown)
    divider.removeEventListener('pointermove', onPointerMove)
    divider.removeEventListener('pointerup', onPointerUp)
    divider.removeEventListener('pointercancel', onPointerCancel)
    divider.removeEventListener('dblclick', onDoubleClick)
  })
}

export function disposeDividerDrag(divider: HTMLElement): void {
  const cleanup = dividerDragCleanups.get(divider)
  if (!cleanup) {
    return
  }
  cleanup()
  dividerDragCleanups.delete(divider)
}
