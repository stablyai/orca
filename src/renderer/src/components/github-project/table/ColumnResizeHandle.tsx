import React, { useEffect, useRef, useState } from 'react'
import type { ColumnPair, ResizeColumnPair } from './column-widths'
import { useTranslate } from '@/i18n/use-translate'

export type GetPairWidths = (index: number) => Pick<ColumnPair, 'widthA' | 'widthB'>

type Props = {
  fieldId: string
  fieldName?: string
  columnIndex: number
  nextFieldId: string
  getPairWidths: GetPairWidths
  onResize: ResizeColumnPair
}

export default function ColumnResizeHandle(props: Props): React.JSX.Element {
  const { fieldName, getPairWidths, fieldId, nextFieldId, columnIndex, onResize } = props
  const t = useTranslate()
  const [drag, setDrag] = useState<
    (ColumnPair & { startX: number; onResize: ResizeColumnPair }) | null
  >(null)
  const dragging = drag !== null
  const [split, setSplit] = useState<number>()
  const handleRef = useRef<HTMLDivElement | null>(null)
  const header = fieldName !== undefined

  if (
    drag &&
    (drag.fieldId !== fieldId ||
      drag.nextFieldId !== nextFieldId ||
      drag.columnIndex !== columnIndex ||
      drag.onResize !== onResize)
  ) {
    setDrag(null)
  }

  function measurePair(): ColumnPair | null {
    const cell = handleRef.current?.parentElement
    const next = cell?.nextElementSibling
    if (!cell || !next) {
      return null
    }
    return {
      fieldId,
      nextFieldId,
      columnIndex,
      pxA: cell.getBoundingClientRect().width,
      pxB: next.getBoundingClientRect().width,
      ...getPairWidths(columnIndex)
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
    if (!drag) {
      return
    }
    const onUp = (): void => {
      setDrag(null)
    }
    const onMove = (e: MouseEvent): void => {
      if ((e.buttons & 1) === 0) {
        onUp()
        return
      }
      drag.onResize(drag, e.clientX - drag.startX)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    window.addEventListener('blur', onUp)
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      window.removeEventListener('blur', onUp)
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
    }
  }, [drag])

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
          const step = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 40 : 8)
          onResize(pair, step)
        }
      }}
      onMouseDown={(e) => {
        if (e.button !== 0) {
          return
        }
        const pair = measurePair()
        if (pair) {
          e.preventDefault()
          e.stopPropagation()
          setDrag({ ...pair, startX: e.clientX, onResize })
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
