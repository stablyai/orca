import { useTranslate } from '@/i18n/use-translate'
import { useLayoutEffect, useRef } from 'react'

export function MarkdownPreviewColumnResize({
  index,
  left,
  width,
  onResize,
  onReset
}: {
  index: number
  left: number
  width: number
  onResize: (index: number, next: number) => void
  onReset: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const drag = useRef<{ x: number; width: number } | null>(null)
  const frame = useRef<number | null>(null)
  const pending = useRef(width)
  useLayoutEffect(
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
      onResize(index, pending.current)
    }
  }
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t('csv.resizeColumn', 'Resize column {{column}}', { column: index + 1 })}
      aria-valuemin={48}
      aria-valuemax={960}
      aria-valuenow={Math.round(width)}
      className="markdown-table-resize"
      style={{ left }}
      onPointerDown={(event) => {
        if (event.button !== 0) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        if (event.currentTarget.setPointerCapture) {
          event.currentTarget.setPointerCapture(event.pointerId)
        }
        drag.current = { x: event.clientX, width }
        pending.current = width
      }}
      onPointerMove={(event) => {
        if (!drag.current) {
          return
        }
        pending.current = drag.current.width + event.clientX - drag.current.x
        if (frame.current === null) {
          frame.current = requestAnimationFrame(() => {
            frame.current = null
            onResize(index, pending.current)
          })
        }
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onReset()
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          onResize(index, width + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 40 : 8))
        } else if (event.key === 'Home') {
          event.preventDefault()
          onReset()
        }
      }}
    />
  )
}
