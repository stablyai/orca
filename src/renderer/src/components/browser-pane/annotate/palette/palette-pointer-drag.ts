import type { Dispatch, RefObject, SetStateAction } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { acquireWebviewsDragPassthrough } from '../../host-guest/drag/webview-drag-passthrough'
import type { AnnotatePalettePosition } from './annotate-palette-position-store'
import { clampPaletteOffset, paletteMeasuredLayout, type PaletteLayout } from './palette-placement'
import {
  measurePaletteSizes,
  paletteDragRest,
  samePaletteSizes,
  type PaletteSizes
} from './palette-drag-geometry'

export type ActivePaletteDrag = {
  end: (commit: boolean) => void
  sizes: PaletteSizes
  rawTop: number
}

export function startPalettePointerDrag({
  event,
  layout,
  bounds,
  palette,
  position,
  topMinRef,
  bottomClearanceRef,
  refreshLimits,
  dragRef,
  setDragging,
  setLayout,
  commitPosition
}: {
  event: React.PointerEvent<HTMLElement>
  layout: PaletteLayout
  bounds: HTMLElement
  palette: HTMLElement
  position: AnnotatePalettePosition
  topMinRef: RefObject<number>
  bottomClearanceRef: RefObject<number>
  /** Brings the limit refs up to date, measured with the palette at `restLeft`. */
  refreshLimits: (restLeft: number) => void
  dragRef: RefObject<ActivePaletteDrag | null>
  setDragging: Dispatch<SetStateAction<boolean>>
  setLayout: Dispatch<SetStateAction<PaletteLayout | null>>
  commitPosition: (
    next: AnnotatePalettePosition,
    animate: boolean,
    reanchor?: 'both' | 'x' | 'y' | 'none'
  ) => void
}): void {
  event.preventDefault()
  const grip = event.currentTarget
  const pointerId = event.pointerId
  // Focus the grip so Esc reaches the drag (and not a focused page, which would exit the mode).
  // focusVisible:false: a mouse drag shouldn't leave a keyboard focus ring on the grip.
  grip.focus({ preventScroll: true, focusVisible: false })
  grip.setPointerCapture?.(pointerId)
  // Pages would swallow the pointer once it crosses them; let the drag see every move.
  const releasePassthrough = acquireWebviewsDragPassthrough()
  const dragSizes = measurePaletteSizes(bounds, palette)
  const { boundsWidth, boundsHeight: rawBoundsHeight, paletteWidth, paletteHeight } = dragSizes
  const startX = event.clientX
  const startY = event.clientY
  const startLeft = layout.left
  const startTop = layout.top
  const dragStart = { ...layout, saved: position }
  let endX = startX
  let endY = startY
  setDragging(true)

  const onMove = (moveEvent: PointerEvent): void => {
    if (moveEvent.pointerId !== pointerId) {
      return
    }
    if (moveEvent.buttons === 0) {
      endDrag(true)
      return
    }
    endX = moveEvent.clientX
    endY = moveEvent.clientY
    const rawTop = startTop + endY - startY
    if (dragRef.current) {
      dragRef.current.rawTop = rawTop
    }
    const previewLeft = clampPaletteOffset(startLeft + endX - startX, boundsWidth, paletteWidth)
    const previewTop = clampPaletteOffset(
      rawTop,
      rawBoundsHeight - bottomClearanceRef.current,
      paletteHeight,
      topMinRef.current
    )
    // Why straight to the style: one state write per drag, not one render per pointer move.
    const nextLeft = `${previewLeft}px`
    const nextTop = `${previewTop}px`
    if (palette.style.left !== nextLeft) {
      palette.style.left = nextLeft
    }
    if (palette.style.top !== nextTop) {
      palette.style.top = nextTop
    }
  }
  const onUp = (upEvent: PointerEvent): void => {
    if (upEvent.pointerId === pointerId) {
      endX = upEvent.clientX
      endY = upEvent.clientY
      endDrag(true)
    }
  }
  const onCancel = (): void => endDrag(false)
  const onKeyDown = (keyEvent: KeyboardEvent): void => {
    if (keyEvent.key !== 'Escape') {
      return
    }
    keyEvent.preventDefault()
    keyEvent.stopImmediatePropagation()
    endDrag(false)
  }
  const toggleListeners = (attach: boolean): void => {
    if (attach) {
      grip.addEventListener('pointermove', onMove)
      grip.addEventListener('pointerup', onUp)
      grip.addEventListener('pointercancel', onCancel)
      grip.addEventListener('lostpointercapture', onCancel)
      window.addEventListener('blur', onCancel)
      addAppKeyListener('keydown', onKeyDown, { first: true })
      return
    }
    grip.removeEventListener('pointermove', onMove)
    grip.removeEventListener('pointerup', onUp)
    grip.removeEventListener('pointercancel', onCancel)
    grip.removeEventListener('lostpointercapture', onCancel)
    window.removeEventListener('blur', onCancel)
    removeAppKeyListener('keydown', onKeyDown)
  }
  const endDrag = (commit: boolean): void => {
    toggleListeners(false)
    releasePassthrough()
    dragRef.current = null
    const sizesNow = measurePaletteSizes(bounds, palette)
    const resized = !samePaletteSizes(sizesNow, dragSizes)
    const released =
      commit && !resized
        ? {
            left: endX === startX ? null : startLeft + endX - startX,
            top: endY === startY ? null : startTop + endY - startY
          }
        : null
    // Why: limits are measured a frame late during a drag, and where the last move left the palette.
    // Measure them where it comes to rest (the horizontal rest never depends on them), then settle.
    refreshLimits(
      paletteDragRest(dragStart, released, topMinRef.current, bottomClearanceRef.current).left
    )
    const restTopMin = topMinRef.current
    const restClearance = bottomClearanceRef.current
    const rest = paletteDragRest(dragStart, released, restTopMin, restClearance)
    setLayout((prev) => {
      if (!prev) {
        return prev
      }
      const restLayout = {
        ...prev,
        left: rest.left,
        top: rest.top,
        topMin: restTopMin,
        bottomClearance: restClearance
      }
      return resized && sizesNow.boundsWidth !== 0
        ? paletteMeasuredLayout(restLayout, sizesNow, dragStart.saved, restTopMin, restClearance)
        : restLayout
    })
    palette.style.left = `${rest.left}px`
    palette.style.top = `${rest.top}px`
    setDragging(false)
    if (rest.save) {
      commitPosition(rest.save, rest.snapped, 'none')
    }
  }
  toggleListeners(true)
  dragRef.current = { end: endDrag, sizes: dragSizes, rawTop: startTop }
}
