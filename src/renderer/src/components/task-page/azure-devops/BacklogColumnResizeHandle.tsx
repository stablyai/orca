import React, { useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  fieldId: string
  currentWidth: number
  minWidth: number
  /** Streams pixel widths during a drag. */
  onResize: (fieldId: string, width: number) => void
  /** Fired once per drag on mouse-up; the place to persist what `onResize` streamed. */
  onResizeEnd?: () => void
}

/** Pixel widths, one column at a time: the table grows and scrolls, as ADO's backlog grid does. */
export function BacklogColumnResizeHandle(props: Props): React.JSX.Element {
  const t = useTranslate()
  const [dragging, setDragging] = useState(false)
  const handleRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ startX: number; startPx: number } | null>(null)
  // Why: the drag listeners are bound once per drag; reading props through a ref keeps them current.
  const propsRef = useRef(props)
  // Why: declared above the drag effect so the ref is already current when a drag starts.
  useEffect(() => {
    propsRef.current = props
  })

  useEffect(() => {
    if (!dragging) {
      return
    }
    const onMove = (e: MouseEvent): void => {
      const drag = dragRef.current
      const current = propsRef.current
      if (!drag) {
        return
      }
      current.onResize(
        current.fieldId,
        Math.max(current.minWidth, drag.startPx + (e.clientX - drag.startX))
      )
    }
    const onUp = (): void => {
      dragRef.current = null
      setDragging(false)
      propsRef.current.onResizeEnd?.()
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
    }
  }, [dragging])

  return (
    <div
      ref={handleRef}
      role="separator"
      aria-orientation="vertical"
      aria-label={t(
        'auto.components.github.project.ColumnResizeHandle.1304289353',
        'Resize column'
      )}
      onMouseDown={(e) => {
        if (e.button !== 0) {
          return
        }
        const cell = handleRef.current?.parentElement
        if (!cell) {
          return
        }
        e.preventDefault()
        e.stopPropagation()
        // Why: the rendered width may exceed the stored one (a flex title column);
        // starting from what the user sees keeps the handle under the cursor.
        dragRef.current = { startX: e.clientX, startPx: cell.offsetWidth || props.currentWidth }
        setDragging(true)
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      style={{
        position: 'absolute',
        right: '-6px',
        top: 0,
        height: '100%',
        width: '12px',
        cursor: 'col-resize',
        userSelect: 'none',
        zIndex: 30,
        background: dragging ? 'rgba(59,130,246,0.25)' : 'transparent'
      }}
      onMouseEnter={(e) => {
        ;(e.currentTarget as HTMLDivElement).style.background = 'rgba(59,130,246,0.25)'
      }}
      onMouseLeave={(e) => {
        if (!dragging) {
          ;(e.currentTarget as HTMLDivElement).style.background = 'transparent'
        }
      }}
    />
  )
}
