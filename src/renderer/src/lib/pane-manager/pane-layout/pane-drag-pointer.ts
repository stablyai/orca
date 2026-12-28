import type { DropZone, PaneExternalDrag } from '../pane-manager-types'
import type { DragReorderCallbacks, DragReorderState } from './pane-drag-reorder'
import {
  handlePaneDrop,
  hideDropOverlay,
  isPaneDropNoOp,
  showDropOverlay
} from './pane-drag-reorder'

const DRAG_THRESHOLD = 5

function suppressNextClick(
  win: Window,
  pointerId: number,
  waitForPointerUp: boolean,
  trackPrimaryButtonMask = false
): void {
  let done = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const cleanup = (): void => {
    if (done) {
      return
    }
    done = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    win.removeEventListener('click', onClick, true)
    win.removeEventListener('pointerdown', onPointerDown, true)
    win.removeEventListener('pointermove', onPointerMove, true)
    win.removeEventListener('pointerup', onPointerDone, true)
    win.removeEventListener('pointercancel', onPointerDone, true)
    win.removeEventListener('blur', cleanup)
  }
  const scheduleCleanup = (): void => {
    if (timer === null) {
      timer = setTimeout(cleanup, 0)
    }
  }
  const onClick = (event: MouseEvent): void => {
    if (event.detail === 0) {
      return
    }
    if (
      'pointerId' in event &&
      typeof event.pointerId === 'number' &&
      event.pointerId !== pointerId
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    cleanup()
  }
  const onPointerDown = (event: PointerEvent): void => {
    // While waiting for the dragged pointer to release, only a fresh primary press of that
    // same pointer proves the earlier release was missed.
    if (!waitForPointerUp || (event.pointerId === pointerId && event.button === 0)) {
      cleanup()
    }
  }
  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerId === pointerId && (event.buttons & 1) === 0) {
      scheduleCleanup()
    }
  }
  const onPointerDone = (event: PointerEvent): void => {
    if (event.pointerId === pointerId) {
      scheduleCleanup()
    }
  }
  win.addEventListener('click', onClick, true)
  win.addEventListener('pointerdown', onPointerDown, true)
  if (waitForPointerUp) {
    if (trackPrimaryButtonMask) {
      win.addEventListener('pointermove', onPointerMove, true)
    }
    win.addEventListener('pointerup', onPointerDone, true)
    win.addEventListener('pointercancel', onPointerDone, true)
  } else {
    win.addEventListener('blur', cleanup)
    scheduleCleanup()
  }
}

export function beginPaneDragFromPointerDown(
  handle: HTMLElement,
  paneId: number,
  state: DragReorderState,
  callbacks: DragReorderCallbacks,
  e: PointerEvent
): (() => void) | null {
  if (
    e.button !== 0 ||
    e.ctrlKey ||
    e.isPrimary === false ||
    (callbacks.getPanes().size < 2 && !callbacks.beginExternalPaneDrag) ||
    state.cleanupActiveDrag
  ) {
    return null
  }
  const isTitleButton = e.target instanceof Element && e.target.closest('.pane-title-text') !== null
  if (!isTitleButton) {
    e.preventDefault()
  }
  e.stopPropagation()
  // The source header can disappear as soon as another tab is previewed.
  const capture = handle.ownerDocument.body
  const win = handle.ownerDocument.defaultView ?? window
  const { pointerId, clientX: startX, clientY: startY } = e
  let captured = false
  let x = startX
  let y = startY
  let dragging = false
  let primaryButtonHeld = true
  let hasPrimaryButtonMask = (e.buttons & 1) !== 0
  let external: PaneExternalDrag | null = null
  const refresh = (): void => {
    if (dragging && !callbacks.isDestroyed()) {
      updateDropTarget(x, y, state, callbacks, external)
    }
  }

  const cleanupDrag = (commitDrop: boolean, waitForPointerUp = false): void => {
    if (state.cleanupActiveDrag !== cleanupDrag) {
      return
    }
    state.cleanupActiveDrag = null
    if (captured) {
      capture.removeEventListener('lostpointercapture', onLostPointerCapture)
    }
    win.removeEventListener('pointermove', onPointerMove, true)
    win.removeEventListener('pointerup', onPointerUp, true)
    win.removeEventListener('pointercancel', onPointerCancel, true)
    win.removeEventListener('blur', onWindowBlur)
    win.removeEventListener('keydown', onKeyDown, true)
    if (captured) {
      captured = false
      try {
        if (capture.hasPointerCapture(pointerId)) {
          capture.releasePointerCapture(pointerId)
        }
      } catch {
        // Electron can lose the pointer to a webview before a cancellation reaches us.
      }
    }
    if (!dragging) {
      return
    }
    dragging = false
    suppressNextClick(win, pointerId, waitForPointerUp, hasPrimaryButtonMask)
    callbacks.getRoot().classList.remove('is-pane-dragging')
    callbacks.getPanes().get(paneId)?.container.classList.remove('is-drag-source')
    try {
      if (commitDrop && !callbacks.isDestroyed()) {
        if (state.currentDropTarget) {
          handlePaneDrop(
            paneId,
            state.currentDropTarget.paneId,
            state.currentDropTarget.zone,
            state,
            callbacks
          )
        } else {
          state.currentExternalDropTarget?.drop()
        }
      }
    } finally {
      callbacks.onDragActiveChange?.(false)
      hideDropOverlay(state)
      state.dragSourcePaneId = null
      state.currentDropTarget = null
      state.currentExternalDropTarget = null
      external?.end()
    }
  }

  const acquirePointerCapture = (): void => {
    if (captured) {
      return
    }
    try {
      capture.setPointerCapture(pointerId)
      captured = true
      capture.addEventListener('lostpointercapture', onLostPointerCapture)
    } catch {
      // Synthetic pointer events or already-released pointers cannot be captured.
    }
  }

  const finishDrag = (ev: PointerEvent): void => {
    primaryButtonHeld = false
    const previous = state.currentExternalDropTarget?.id
    const moved = x !== ev.clientX || y !== ev.clientY
    x = ev.clientX
    y = ev.clientY
    refresh()
    // Removing a hovered tab can put a different tab or a new-tab gap under a stationary pointer.
    cleanupDrag(moved || previous === state.currentExternalDropTarget?.id)
  }

  const onPointerMove = (ev: PointerEvent): void => {
    if (ev.pointerId !== pointerId) {
      return
    }
    if (callbacks.isDestroyed()) {
      cleanupDrag(false)
      return
    }
    if ((ev.buttons & 1) !== 0) {
      hasPrimaryButtonMask = true
    } else if (hasPrimaryButtonMask) {
      // Releasing primary while another button stays down emits pointermove instead of pointerup.
      finishDrag(ev)
      return
    }
    x = ev.clientX
    y = ev.clientY
    if (!dragging && Math.hypot(x - startX, y - startY) >= DRAG_THRESHOLD) {
      dragging = true
      acquirePointerCapture()
      state.dragSourcePaneId = paneId
      callbacks.getRoot().classList.add('is-pane-dragging')
      callbacks.onDragActiveChange?.(true)
      callbacks.getPanes().get(paneId)?.container.classList.add('is-drag-source')
      showDropOverlay(state)
      external = callbacks.beginExternalPaneDrag?.(paneId, refresh) ?? null
    }
    refresh()
  }

  const onPointerUp = (ev: PointerEvent): void => {
    if (ev.pointerId === pointerId) {
      finishDrag(ev)
    }
  }
  const onPointerCancel = (ev: PointerEvent): void => {
    if (ev.pointerId === pointerId) {
      primaryButtonHeld = false
      cleanupDrag(false)
    }
  }
  const onLostPointerCapture = (ev: PointerEvent): void => {
    if (ev.target === capture && ev.pointerId === pointerId) {
      cleanupDrag(false, primaryButtonHeld)
    }
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      cleanupDrag(false, primaryButtonHeld)
    }
  }
  const onWindowBlur = (): void => cleanupDrag(false, primaryButtonHeld)

  state.cleanupActiveDrag = cleanupDrag
  // Defer pointer capture on the title button until the drag threshold is crossed so clicks still rename.
  if (!isTitleButton) {
    acquirePointerCapture()
  }
  win.addEventListener('pointermove', onPointerMove, true)
  win.addEventListener('pointerup', onPointerUp, true)
  win.addEventListener('pointercancel', onPointerCancel, true)
  win.addEventListener('keydown', onKeyDown, true)
  // A capturing window listener would also hear element blurs when focus moves between panes.
  win.addEventListener('blur', onWindowBlur)
  return () => cleanupDrag(false)
}

export function attachPaneDrag(
  handle: HTMLElement,
  paneId: number,
  state: DragReorderState,
  callbacks: DragReorderCallbacks
): () => void {
  let cleanupCurrentDrag: (() => void) | null = null
  const onPointerDown = (e: PointerEvent): void => {
    cleanupCurrentDrag = beginPaneDragFromPointerDown(handle, paneId, state, callbacks, e)
  }

  handle.addEventListener('pointerdown', onPointerDown)
  return () => {
    cleanupCurrentDrag?.()
    cleanupCurrentDrag = null
    handle.removeEventListener('pointerdown', onPointerDown)
  }
}

function updateDropTarget(
  clientX: number,
  clientY: number,
  state: DragReorderState,
  callbacks: DragReorderCallbacks,
  external: PaneExternalDrag | null
): void {
  const overlay = state.dropOverlay
  if (!overlay) {
    return
  }
  state.currentDropTarget = null
  state.currentExternalDropTarget = external?.resolve(clientX, clientY) ?? null
  if (state.currentExternalDropTarget) {
    const { rect, overlayKind } = state.currentExternalDropTarget
    positionDropOverlay(overlay, rect, overlayKind)
    return
  }
  const panes = callbacks.getPanes()
  const source = state.dragSourcePaneId
  if (source !== null) {
    for (const pane of panes.values()) {
      if (pane.id === source) {
        continue
      }
      const rect = pane.container.getBoundingClientRect()
      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom ||
        !pane.container.checkVisibility({ visibilityProperty: true })
      ) {
        continue
      }
      const zone = resolveDropZone(clientX, clientY, rect)
      if (!isPaneDropNoOp(source, pane.id, zone, panes)) {
        state.currentDropTarget = { paneId: pane.id, zone }
        positionDropOverlay(overlay, paneDropRect(rect, zone))
        return
      }
    }
  }
  overlay.style.display = 'none'
}

export function resolveDropZone(clientX: number, clientY: number, rect: DOMRect): DropZone {
  const relX = (clientX - rect.left) / rect.width
  const relY = (clientY - rect.top) / rect.height
  const distances = {
    top: relY,
    bottom: 1 - relY,
    left: relX,
    right: 1 - relX
  } satisfies Record<DropZone, number>
  return (Object.entries(distances).sort((a, b) => a[1] - b[1])[0]?.[0] ?? 'right') as DropZone
}

export function paneDropRect(rect: DOMRect, zone: DropZone): DOMRect {
  const halfWidth = rect.width / 2
  const halfHeight = rect.height / 2
  return new DOMRect(
    rect.left + (zone === 'right' ? halfWidth : 0),
    rect.top + (zone === 'bottom' ? halfHeight : 0),
    zone === 'left' || zone === 'right' ? halfWidth : rect.width,
    zone === 'top' || zone === 'bottom' ? halfHeight : rect.height
  )
}

function positionDropOverlay(
  overlay: HTMLElement,
  rect: DOMRect,
  kind: 'area' | 'insertion' = 'area'
): void {
  overlay.style.display = ''
  overlay.dataset.paneDropOverlayKind = kind
  overlay.style.left = `${rect.left + window.scrollX}px`
  overlay.style.top = `${rect.top + window.scrollY}px`
  overlay.style.width = `${rect.width}px`
  overlay.style.height = `${rect.height}px`
}
