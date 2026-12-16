import React, { useEffect, useRef, useState } from 'react'
import { MIN_COLUMN_WIDTH } from './column-widths'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  fieldId: string
  fieldName?: string
  pxBeforeFr: boolean
  nextFieldId: string
  currentWidth: number
  nextWidth: number
  onResize: (fieldId: string, width: number, nextFieldId: string, nextWidth: number) => void
}

type ColumnPair = { pxA: number; pxB: number; widthA: number; widthB: number }

function resizePair(
  { pxA, pxB, widthA, widthB }: ColumnPair,
  delta: number,
  {
    fieldId,
    nextFieldId,
    pxBeforeFr,
    onResize
  }: Pick<Props, 'fieldId' | 'nextFieldId' | 'pxBeforeFr' | 'onResize'>
): void {
  const totalPx = pxA + pxB
  if (totalPx <= MIN_COLUMN_WIDTH * 2) {
    return
  }
  const newPxA = Math.max(MIN_COLUMN_WIDTH, Math.min(totalPx - MIN_COLUMN_WIDTH, pxA + delta))
  if (pxBeforeFr) {
    // The grid shares remaining space among the flexible tracks. Keep their weights intact.
    onResize(fieldId, Math.round(newPxA), nextFieldId, widthB)
    return
  }
  if (newPxA === pxA) {
    onResize(fieldId, widthA, nextFieldId, widthB)
    return
  }
  // CSS clamps pixels, not fr weights. The unclamped track gives the scale for both tracks.
  const pxPerUnit =
    pxA === MIN_COLUMN_WIDTH || pxB === MIN_COLUMN_WIDTH
      ? Math.min(pxA / widthA, pxB / widthB)
      : totalPx / (widthA + widthB)
  onResize(fieldId, newPxA / pxPerUnit, nextFieldId, (totalPx - newPxA) / pxPerUnit)
}

export default function ColumnResizeHandle(props: Props): React.JSX.Element {
  const { fieldName, currentWidth, nextWidth, fieldId, nextFieldId, pxBeforeFr, onResize } = props
  const t = useTranslate()
  const [dragging, setDragging] = useState(false)
  const [split, setSplit] = useState<number>()
  const handleRef = useRef<HTMLDivElement | null>(null)
  const keyboardRef = useRef<(ColumnPair & Pick<Props, 'nextFieldId' | 'onResize'>) | null>(null)
  const dragRef = useRef<(ColumnPair & { startX: number }) | null>(null)
  const header = fieldName !== undefined

  function measurePair(): ColumnPair | null {
    const cell = handleRef.current?.parentElement
    const next = cell?.nextElementSibling
    if (!cell || !next) {
      return null
    }
    return {
      pxA: cell.getBoundingClientRect().width,
      pxB: next.getBoundingClientRect().width,
      widthA: currentWidth,
      widthB: nextWidth
    }
  }

  useEffect(() => {
    if (!header) {
      return
    }
    const cell = handleRef.current?.parentElement
    const next = cell?.nextElementSibling
    if (!cell || !next) {
      return
    }
    // A viewport resize changes the pixel split even when both stored widths stay the same.
    const observer = new ResizeObserver(() => {
      const width = cell.getBoundingClientRect().width
      const total = width + next.getBoundingClientRect().width
      if (total > 0) {
        setSplit(Math.round((100 * width) / total))
      }
    })
    observer.observe(cell)
    observer.observe(next)
    return () => observer.disconnect()
  }, [header, nextFieldId])

  useEffect(() => {
    if (!dragging) {
      return
    }
    const onMove = (e: MouseEvent): void => {
      const drag = dragRef.current
      if (drag) {
        resizePair(drag, e.clientX - drag.startX, { fieldId, nextFieldId, pxBeforeFr, onResize })
      }
    }
    const onUp = (): void => {
      dragRef.current = null
      setDragging(false)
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
  }, [dragging, fieldId, nextFieldId, pxBeforeFr, onResize])

  return (
    <div
      ref={handleRef}
      role="separator"
      aria-orientation="vertical"
      aria-hidden={header ? undefined : true}
      aria-valuenow={header ? split : undefined}
      aria-label={
        fieldName
          ? t('csv.resizeColumn', 'Resize column {{column}}', { column: fieldName })
          : t('auto.components.github.project.ColumnResizeHandle.1304289353', 'Resize column')
      }
      tabIndex={header ? 0 : undefined}
      className="focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      onKeyDown={(e) => {
        if (!header || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) {
          return
        }
        const pair = measurePair()
        if (pair) {
          e.preventDefault()
          e.stopPropagation()
          // Like a drag, reversing the keys must recover even a weight hidden by CSS's minimum.
          let start = keyboardRef.current
          if (
            !start ||
            start.nextFieldId !== nextFieldId ||
            start.onResize !== onResize ||
            Math.abs(start.pxA + start.pxB - pair.pxA - pair.pxB) >= 0.5
          ) {
            start = { ...pair, nextFieldId, onResize }
            keyboardRef.current = start
          }
          const step = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 40 : 8)
          resizePair(start, pair.pxA - start.pxA + step, props)
        }
      }}
      onBlur={() => {
        keyboardRef.current = null
      }}
      onMouseDown={(e) => {
        if (e.button !== 0) {
          return
        }
        const pair = measurePair()
        if (pair) {
          e.preventDefault()
          e.stopPropagation()
          keyboardRef.current = null
          dragRef.current = { ...pair, startX: e.clientX }
          setDragging(true)
        }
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
