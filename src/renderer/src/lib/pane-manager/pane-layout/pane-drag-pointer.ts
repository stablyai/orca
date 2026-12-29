import type { DropZone, PaneExternalDrag } from '../pane-manager-types'
import type { DragReorderCallbacks, DragReorderState } from './pane-drag-reorder'
import {
  handlePaneDrop,
  hideDropOverlay,
  isPaneDropNoOp,
  showDropOverlay
} from './pane-drag-reorder'

const DRAG_THRESHOLD = 5

export function beginPaneDragFromPointerDown(
  handle: HTMLElement,
  paneId: number,
  state: DragReorderState,
  callbacks: DragReorderCallbacks,
  e: PointerEvent,
  claimPress = true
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
  // An unclaimed press stays an ordinary one: it still blurs fields, dismisses menus and clicks.
  if (claimPress) {
    e.preventDefault()
    e.stopPropagation()
  }
  // The source header can disappear as soon as another tab is previewed.
  const capture = handle.ownerDocument.body
  const { pointerId, clientX: startX, clientY: startY } = e
  let x = startX
  let y = startY
  let dragging = false
  let external: PaneExternalDrag | null = null
  const refresh = (): void => {
    if (dragging && !callbacks.isDestroyed()) {
      updateDropTarget(x, y, state, callbacks, external)
    }
  }

  const cleanupDrag = (commitDrop: boolean): void => {
    if (state.cleanupActiveDrag !== cleanupDrag) {
      return
    }
    state.cleanupActiveDrag = null
    capture.removeEventListener('lostpointercapture', onCaptureLost)
    window.removeEventListener('pointermove', onPointerMove, true)
    window.removeEventListener('pointerup', onPointerUp, true)
    window.removeEventListener('pointercancel', onPointerCancel, true)
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('keydown', onKeyDown, true)
    // A cancelled drag keeps the capture until release, so that release cannot click the handle it began on.
    if (!dragging) {
      return
    }
    dragging = false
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

  const onPointerMove = (ev: PointerEvent): void => {
    if (ev.pointerId !== pointerId) {
      return
    }
    if (callbacks.isDestroyed()) {
      cleanupDrag(false)
      return
    }
    x = ev.clientX
    y = ev.clientY
    if (!dragging && Math.hypot(x - startX, y - startY) >= DRAG_THRESHOLD) {
      dragging = true
      // Capturing only once the press is a drag leaves a plain click with the handle it landed on.
      capture.setPointerCapture(pointerId)
      state.dragSourcePaneId = paneId
      callbacks.getRoot().classList.add('is-pane-dragging')
      callbacks.onDragActiveChange?.(true)
      callbacks.getPanes().get(paneId)?.container.classList.add('is-drag-source')
      showDropOverlay(state)
      external = callbacks.beginExternalPaneDrag?.(paneId, refresh) ?? null
    }
    if (dragging) {
      external?.followOutside?.(ev)
    }
    refresh()
  }

  const onPointerUp = (ev: PointerEvent): void => {
    if (ev.pointerId === pointerId) {
      if (dragging && external?.dropOutside?.(ev)) {
        cleanupDrag(false)
        return
      }
      const previous = state.currentExternalDropTarget?.id
      const moved = x !== ev.clientX || y !== ev.clientY
      x = ev.clientX
      y = ev.clientY
      refresh()
      // Removing a hovered tab can put a different tab or a new-tab gap under a stationary pointer.
      cleanupDrag(moved || previous === state.currentExternalDropTarget?.id)
    }
  }
  const onPointerCancel = (ev: PointerEvent): void => {
    if (ev.pointerId === pointerId) {
      cleanupDrag(false)
    }
  }
  // Taking the capture from a touched handle fires its own loss event, which bubbles here.
  const onCaptureLost = (ev: PointerEvent): void => {
    if (ev.target === capture) {
      onPointerCancel(ev)
    }
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      cleanupDrag(false)
    }
  }
  const onWindowBlur = (): void => cleanupDrag(false)

  state.cleanupActiveDrag = cleanupDrag
  capture.addEventListener('lostpointercapture', onCaptureLost)
  window.addEventListener('pointermove', onPointerMove, true)
  window.addEventListener('pointerup', onPointerUp, true)
  window.addEventListener('pointercancel', onPointerCancel, true)
  window.addEventListener('keydown', onKeyDown, true)
  // A capturing window listener would also hear element blurs when focus moves between panes.
  window.addEventListener('blur', onWindowBlur)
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
    if (overlayKind === 'elsewhere') {
      overlay.style.display = 'none'
    } else {
      positionDropOverlay(overlay, rect, overlayKind)
    }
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
