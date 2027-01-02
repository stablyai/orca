import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import type { CsvCellPosition } from './csv-cell-selection'
import type { CsvGridInteraction } from './csv-grid-interaction'
import { CSV_ROW_HEIGHT, SCROLL_WINDOW_ROWS } from './useCsvRowWindow'

function isCsvCellInViewport(
  grid: HTMLDivElement | null,
  position: CsvCellPosition,
  viewport: DOMRect,
  rowNumberWidth: number
): boolean {
  const cell = grid
    ?.querySelector(`[data-csv-row="${position.row}"][data-csv-column="${position.column}"]`)
    ?.getBoundingClientRect()
  return Boolean(
    cell &&
    cell.bottom > viewport.top + (position.row ? CSV_ROW_HEIGHT : 0) &&
    cell.top < viewport.bottom &&
    cell.right > viewport.left + rowNumberWidth &&
    cell.left < viewport.right
  )
}

function isSameCellPosition(a: CsvCellPosition | null, b: CsvCellPosition): boolean {
  return a !== null && a.row === b.row && a.column === b.column
}

/** Scrolls to the focused cell. Returns what a scroll must do: commit an edit whose cell left the view. */
export function useCsvFocusedCellScroll({
  interaction,
  activeMounted,
  rows,
  columns,
  rowNumberWidth,
  windowStart,
  setWindowStart,
  scrollRef,
  gridRef
}: {
  interaction: CsvGridInteraction | undefined
  activeMounted: boolean | undefined
  rows: Virtualizer<HTMLDivElement, Element>
  columns: Virtualizer<HTMLDivElement, Element>
  rowNumberWidth: number
  windowStart: number
  setWindowStart: (start: number) => void
  scrollRef: RefObject<HTMLDivElement | null>
  gridRef: RefObject<HTMLDivElement | null>
}): (scroller: HTMLDivElement) => void {
  const scrolledFocusVersion = useRef(-1)
  const pendingEditScroll = useRef<CsvCellPosition | null>(null)
  const active = interaction?.selection?.focus
  const editingPosition = interaction?.editing?.position ?? null
  useLayoutEffect(() => {
    if (!editingPosition) {
      pendingEditScroll.current = null
      return
    }
    const viewport = scrollRef.current?.getBoundingClientRect()
    if (
      isSameCellPosition(pendingEditScroll.current, editingPosition) &&
      activeMounted &&
      viewport &&
      isCsvCellInViewport(gridRef.current, editingPosition, viewport, rowNumberWidth)
    ) {
      pendingEditScroll.current = null
    }
  }, [activeMounted, editingPosition, rowNumberWidth, scrollRef, gridRef])
  useLayoutEffect(() => {
    if (!active || scrolledFocusVersion.current === interaction?.focusVersion) {
      return
    }
    // The sticky header belongs to every row window. Only its column can be off screen.
    const targetWindow =
      active.row === 0
        ? windowStart
        : Math.floor((active.row - 1) / SCROLL_WINDOW_ROWS) * SCROLL_WINDOW_ROWS
    if (targetWindow !== windowStart) {
      if (editingPosition) {
        pendingEditScroll.current = editingPosition
      }
      setWindowStart(targetWindow)
      return
    }
    const viewport = scrollRef.current?.getBoundingClientRect()
    if (
      editingPosition &&
      viewport &&
      !isCsvCellInViewport(gridRef.current, editingPosition, viewport, rowNumberWidth)
    ) {
      pendingEditScroll.current = editingPosition
    }
    if (active.row > 0) {
      rows.scrollToIndex(active.row - 1 - windowStart, { align: 'auto' })
    }
    columns.scrollToIndex(active.column, { align: 'auto' })
    scrolledFocusVersion.current = interaction?.focusVersion ?? -1
  }, [
    active,
    editingPosition,
    interaction?.focusVersion,
    rows,
    columns,
    windowStart,
    rowNumberWidth,
    setWindowStart,
    scrollRef,
    gridRef
  ])
  return (scroller) => {
    if (!interaction?.editing) {
      return
    }
    const position = interaction.editing.position
    const viewport = scroller.getBoundingClientRect()
    if (isSameCellPosition(pendingEditScroll.current, position)) {
      if (isCsvCellInViewport(gridRef.current, position, viewport, rowNumberWidth)) {
        pendingEditScroll.current = null
      }
      return
    }
    // Caret visibility can scroll a clipped input while the user is still typing.
    if (isCsvCellInViewport(gridRef.current, position, viewport, rowNumberWidth)) {
      return
    }
    if (!interaction.commit()) {
      if (position.row > 0) {
        rows.scrollToIndex(position.row - 1 - windowStart, { align: 'auto' })
      }
      columns.scrollToIndex(position.column, { align: 'auto' })
    }
  }
}
