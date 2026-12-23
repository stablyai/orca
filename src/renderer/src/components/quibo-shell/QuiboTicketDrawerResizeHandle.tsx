import type React from 'react'
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'

const DRAWER_MIN_WIDTH = 420
const STEP = 16

/** The drawer never outgrows the window, also when that is narrower than its smallest width. */
export const drawerWidthStyle = (width: number): string => `min(${width}px, 100%)`

/** The drawer's left edge: a drag, or the arrow keys, with Shift for bigger steps. */
export function QuiboTicketDrawerResizeHandle({
  panelRef,
  width,
  onWidthChange
}: {
  panelRef: React.RefObject<HTMLElement | null>
  width: number
  onWidthChange: (width: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const stopRef = useRef<(() => void) | null>(null)
  const [max, setMax] = useState<number | undefined>(undefined)
  useLayoutEffect(() => () => stopRef.current?.(), [])

  const readMax = (): number =>
    Math.max(DRAWER_MIN_WIDTH, panelRef.current?.offsetParent?.clientWidth ?? width)
  const clamp = (next: number, limit: number): number =>
    Math.round(Math.min(limit, Math.max(DRAWER_MIN_WIDTH, next)))
  const shown = max === undefined ? width : Math.min(width, max)

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return
    }
    const limit = readMax()
    const from = Math.min(width, limit)
    const step = event.shiftKey ? STEP * 4 : STEP
    const next =
      event.key === 'ArrowLeft'
        ? from + step
        : event.key === 'ArrowRight'
          ? from - step
          : event.key === 'Home'
            ? DRAWER_MIN_WIDTH
            : event.key === 'End'
              ? limit
              : null
    if (next === null) {
      return
    }
    event.preventDefault()
    setMax(limit)
    onWidthChange(clamp(next, limit))
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    const panel = panelRef.current
    if (event.button !== 0 || stopRef.current || !panel) {
      return
    }
    event.preventDefault()
    const handle = event.currentTarget
    const { pointerId, clientX: startX } = event
    handle.setPointerCapture(pointerId)
    const startWidth = panel.getBoundingClientRect().width
    const limit = readMax()
    let dragged: number | null = null
    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== pointerId) {
        return
      }
      if (move.buttons === 0) {
        stop()
        return
      }
      dragged = clamp(startWidth + startX - move.clientX, limit)
      // Straight to the style, so a drag does not render the ticket on every frame.
      panel.style.width = drawerWidthStyle(dragged)
    }
    const stop = (): void => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', stop)
      handle.removeEventListener('pointercancel', stop)
      stopRef.current = null
      if (dragged !== null) {
        setMax(limit)
        onWidthChange(dragged)
      }
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', stop)
    handle.addEventListener('pointercancel', stop)
    stopRef.current = stop
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t('quibo.shell.drawer.resize', 'Resize ticket drawer')}
      aria-valuemin={DRAWER_MIN_WIDTH}
      aria-valuemax={max}
      aria-valuenow={shown}
      aria-valuetext={`${shown}px`}
      className="absolute top-0 bottom-0 left-0 z-10 w-1.5 cursor-col-resize touch-none outline-none transition-colors hover:bg-ring/40 focus-visible:bg-ring motion-reduce:transition-none"
      onFocus={() => setMax(readMax())}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
    />
  )
}
