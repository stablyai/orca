import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import type { CsvColumnWidths } from '@/lib/editor/csv/csv-column-width-preferences'

export const DEFAULT_COLUMN_WIDTH = 80

/** Widths the user set win over widths guessed from the text. A caller that stores none gets them kept here. */
export function useCsvGridColumnWidths({
  header,
  sampleRows,
  columnCount,
  columnWidths,
  onColumnWidthsChange
}: {
  header: string[]
  sampleRows: string[][]
  columnCount: number
  columnWidths?: CsvColumnWidths
  onColumnWidthsChange?: (widths: CsvColumnWidths) => void
}) {
  const [localWidths, setLocalWidths] = useState<CsvColumnWidths>({})
  const widthOverrides = columnWidths ?? localWidths
  const contentWidths = useMemo(() => {
    const result = Array.from({ length: columnCount }, () => DEFAULT_COLUMN_WIDTH)
    for (const row of [header, ...sampleRows.slice(0, 200)]) {
      row.forEach((cell, index) => {
        if (index < columnCount) {
          result[index] = Math.max(result[index]!, Math.min(320, cell.length * 7 + 24))
        }
      })
    }
    return result
  }, [header, sampleRows, columnCount])
  const columnWidth = (index: number): number =>
    widthOverrides[index] ?? contentWidths[index] ?? DEFAULT_COLUMN_WIDTH
  const changeColumnWidth = (index: number, width?: number): void => {
    const next = { ...widthOverrides }
    if (width === undefined) {
      delete next[index]
    } else {
      next[index] = width
    }
    if (onColumnWidthsChange) {
      onColumnWidthsChange(next)
    } else {
      setLocalWidths(next)
    }
  }
  return { contentWidths, columnWidth, changeColumnWidth }
}

/** The virtualizer remembers sizes, so widths changed from outside (undo, a moved column) are put in by hand. */
export function useCsvColumnWidthSync({
  columns,
  columnCount,
  columnWidths,
  contentWidths
}: {
  columns: Virtualizer<HTMLDivElement, Element>
  columnCount: number
  columnWidths: CsvColumnWidths | undefined
  contentWidths: number[]
}): void {
  const appliedColumnWidthsRef = useRef<CsvColumnWidths | undefined>(columnWidths)
  useLayoutEffect(() => columns.measure(), [columns, contentWidths])
  useLayoutEffect(() => {
    const previous = appliedColumnWidthsRef.current
    appliedColumnWidthsRef.current = columnWidths
    if (previous === columnWidths) {
      return
    }
    const keys = new Set([...Object.keys(previous ?? {}), ...Object.keys(columnWidths ?? {})])
    for (const key of keys) {
      const index = Number(key)
      if (!Number.isInteger(index) || index < 0 || index >= columnCount) {
        continue
      }
      if (previous?.[index] === columnWidths?.[index]) {
        continue
      }
      const nextWidth = columnWidths?.[index] ?? contentWidths[index] ?? DEFAULT_COLUMN_WIDTH
      if (columns.itemSizeCache.get(index) !== nextWidth) {
        columns.resizeItem(index, nextWidth)
      }
    }
  }, [columnCount, columnWidths, columns, contentWidths])
}
