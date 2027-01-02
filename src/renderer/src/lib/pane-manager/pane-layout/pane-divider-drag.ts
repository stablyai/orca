import {
  MIN_PANE_SIZE,
  capturePaneDragExtent,
  resizeNestedPanes,
  restoreNestedPanes,
  type PaneDragExtent
} from './pane-nested-drag-extent'
import { holdPtyResizesForPaneSubtrees } from './pane-pty-resize-hold'
import {
  equalizePaneSplitSizes,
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

const dividerDragCleanups = new WeakMap<HTMLElement, () => void>()

function createDividerFlexFrameScheduler({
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
  let prevExtent: PaneDragExtent | null = null
  let nextExtent: PaneDragExtent | null = null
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
      resizeNestedPanes(prevExtent, newPrev)
      resizeNestedPanes(nextExtent, newNext)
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
        restoreNestedPanes(prevExtent)
        restoreNestedPanes(nextExtent)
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
    prevExtent = null
    nextExtent = null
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
    const previousExtent = capturePaneDragExtent(previousPane, prevSize, direction)
    const followingExtent = capturePaneDragExtent(nextPane, nextSize, direction)
    const fitsMinimums = previousExtent.minimum + followingExtent.minimum <= measuredTotalSize
    if (!fitsMinimums) {
      // Without room for every nested pane, keep the divider free and leave nested ratios alone.
      minPrev = Math.min(MIN_PANE_SIZE, measuredTotalSize / 2)
      maxPrev = measuredTotalSize - minPrev
    } else {
      // A nested side already below its minimum must not jump when the drag starts.
      minPrev = Math.max(MIN_PANE_SIZE, Math.min(previousExtent.minimum, prevSize))
      maxPrev =
        measuredTotalSize - Math.max(MIN_PANE_SIZE, Math.min(followingExtent.minimum, nextSize))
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
    prevExtent = fitsMinimums ? previousExtent : null
    nextExtent = fitsMinimums ? followingExtent : null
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
    // The second click of a double-click also starts a drag. Drop that capture
    // before equalize so the two do not fight (#9644).
    finishActiveDrag(false)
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
