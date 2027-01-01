import { useEffect, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export function ColumnResizeHandle({
  column,
  width,
  minWidth,
  maxWidth,
  className,
  onResize,
  onReset
}: {
  /** Names the column for assistive tech. */
  column: string | number
  width: number
  minWidth: number
  maxWidth: number
  className?: string
  onResize: (width: number) => void
  /** Double-click or Home. */
  onReset: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const drag = useRef<{ x: number; width: number } | null>(null)
  const frame = useRef<number | null>(null)
  const pendingWidth = useRef(width)
  // The width last asked for, which a slow render may not show yet.
  const requestedWidth = useRef(width)
  const resize = (next: number): void => {
    const clamped = Math.max(minWidth, Math.min(maxWidth, next))
    if (clamped !== requestedWidth.current) {
      requestedWidth.current = clamped
      onResize(clamped)
    }
  }
  useEffect(
    () => () => {
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current)
      }
    },
    []
  )
  const finish = (): void => {
    if (!drag.current) {
      return
    }
    drag.current = null
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current)
      frame.current = null
      resize(pendingWidth.current)
    }
  }
  return (
    <div
      data-slot="column-resize-handle"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t('csv.resizeColumn', 'Resize column {{column}}', { column })}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={Math.round(width)}
      className={cn(
        'absolute inset-y-0 right-0 w-2 cursor-col-resize touch-none select-none hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        className
      )}
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return
        }
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX, width }
        pendingWidth.current = width
        requestedWidth.current = width
      }}
      onPointerMove={(event) => {
        if (!drag.current) {
          return
        }
        if (event.clientX === drag.current.x && pendingWidth.current === drag.current.width) {
          return
        }
        pendingWidth.current = drag.current.width + event.clientX - drag.current.x
        if (frame.current === null) {
          frame.current = requestAnimationFrame(() => {
            frame.current = null
            resize(pendingWidth.current)
          })
        }
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onBlur={finish}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          requestedWidth.current = width
          resize(width + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 40 : 8))
        } else if (event.key === 'Home') {
          event.preventDefault()
          onReset()
        }
      }}
    />
  )
}
