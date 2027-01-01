import { useCallback, useEffect, useId, useLayoutEffect, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useTranslate } from '@/i18n/use-translate'
import type { EditorTabViewStateOwner } from '@/lib/editor/view-state/editor-view-state-cache'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  useViewerPendingFocus,
  type ViewerFocusPane
} from '@/components/editor/commands/use-viewer-pending-focus'
import { csvSelectionBounds, type CsvCellPosition } from './csv-cell-selection'
import { CsvGridRowCells } from './CsvGridCell'
import { CsvRowWindowControls } from './CsvRowWindowControls'
import { CSV_ROW_HEIGHT, SCROLL_WINDOW_ROWS, useCsvRowWindow } from './useCsvRowWindow'
import type { CsvGridInteraction } from './csv-grid-interaction'
import {
  DEFAULT_COLUMN_WIDTH,
  useCsvColumnWidthSync,
  useCsvGridColumnWidths
} from './columns/useCsvGridColumnWidths'
import type { CsvColumnWidths } from '@/lib/editor/csv/csv-column-width-preferences'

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

export function CsvGrid({
  header,
  rowCount,
  columnCount,
  sampleRows,
  getRow,
  onVisibleRows,
  onOpenUrl,
  interaction,
  columnWidths,
  onColumnWidthsChange,
  focusPane = null,
  scrollCacheKey,
  viewStateOwner
}: {
  header: string[]
  rowCount: number
  columnCount: number
  sampleRows: string[][]
  getRow: (index: number) => string[] | undefined
  onVisibleRows?: (first: number, last: number) => void
  onOpenUrl?: (url: string, event: React.MouseEvent<HTMLAnchorElement>) => void
  interaction?: CsvGridInteraction
  columnWidths?: CsvColumnWidths
  onColumnWidthsChange?: (widths: CsvColumnWidths) => void
  focusPane?: ViewerFocusPane | null
  scrollCacheKey?: string
  viewStateOwner?: EditorTabViewStateOwner
}): React.JSX.Element {
  const t = useTranslate()
  const scrollRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const gridId = useId()
  const dragging = useRef(false)
  const scrolledFocusVersion = useRef(-1)
  const pendingEditScroll = useRef<CsvCellPosition | null>(null)
  const focusGrid = useCallback(() => gridRef.current?.focus({ preventScroll: true }), [])
  useViewerPendingFocus(focusPane, gridRef)
  const { savedScroll, observeRect, windowStart, setWindowStart, saveScroll, moveWindow } =
    useCsvRowWindow({ rowCount, scrollRef, scrollCacheKey, viewStateOwner })
  const rowNumberWidth = Math.max(48, String(rowCount).length * 8 + 16)
  const { contentWidths, columnWidth, changeColumnWidth } = useCsvGridColumnWidths({
    header,
    sampleRows,
    columnCount,
    columnWidths,
    onColumnWidthsChange
  })
  const rows = useVirtualizer({
    count: Math.min(SCROLL_WINDOW_ROWS, Math.max(0, rowCount - windowStart)),
    getScrollElement: () => scrollRef.current,
    estimateSize: () => CSV_ROW_HEIGHT,
    initialOffset: savedScroll ? savedScroll.top : 0,
    observeElementRect: observeRect,
    overscan: 12,
    paddingStart: CSV_ROW_HEIGHT,
    scrollPaddingStart: CSV_ROW_HEIGHT,
    useFlushSync: false
  })
  const columns = useVirtualizer({
    horizontal: true,
    count: columnCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: columnWidth,
    initialOffset: savedScroll ? savedScroll.left : 0,
    observeElementRect: observeRect,
    paddingStart: rowNumberWidth,
    scrollPaddingStart: rowNumberWidth,
    overscan: 2,
    useFlushSync: false
  })
  useCsvColumnWidthSync({ columns, columnCount, columnWidths, contentWidths })
  const virtualRows = rows.getVirtualItems()
  const virtualColumns = columns.getVirtualItems()
  const first = virtualRows[0]?.index
  const last = virtualRows.at(-1)?.index
  useEffect(() => {
    if (first !== undefined && last !== undefined) {
      onVisibleRows?.(first + windowStart, last + windowStart)
    }
  }, [first, last, windowStart, onVisibleRows])
  const setColumnWidth = useLatestHandler((index: number, width?: number) => {
    changeColumnWidth(index, width)
    columns.resizeItem(index, width ?? contentWidths[index] ?? DEFAULT_COLUMN_WIDTH)
  })
  const edit = useLatestHandler((row: number, column: number) => interaction?.edit(row, column))
  const openUrl = useLatestHandler((url: string, event: React.MouseEvent<HTMLAnchorElement>) =>
    onOpenUrl?.(url, event)
  )
  const selection = interaction?.selection ?? null
  const active = selection?.focus
  const editingPosition = interaction?.editing?.position ?? null
  const bounds = selection && csvSelectionBounds(selection)
  const renderCells = (row: number, values: string[] | undefined): React.JSX.Element => (
    <CsvGridRowCells
      gridId={gridId}
      row={row}
      values={values}
      columns={virtualColumns}
      selection={bounds && row >= bounds.firstRow && row <= bounds.lastRow ? selection : null}
      editor={interaction?.editing?.position.row === row ? interaction : undefined}
      onEdit={interaction ? edit : undefined}
      onOpenUrl={row > 0 && onOpenUrl ? openUrl : undefined}
      setColumnWidth={row === 0 ? setColumnWidth : undefined}
      focusGrid={focusGrid}
    />
  )
  const activeMounted =
    active &&
    virtualColumns.some((column) => column.index === active.column) &&
    (active.row === 0 || virtualRows.some((row) => row.index + windowStart + 1 === active.row))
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
  }, [activeMounted, editingPosition, rowNumberWidth])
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
    rowNumberWidth
  ])
  useEffect(() => {
    const finish = (): void => {
      dragging.current = false
    }
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    window.addEventListener('blur', finish)
    return () => {
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      window.removeEventListener('blur', finish)
    }
  }, [])
  const pointerCell = (event: React.PointerEvent): { row: number; column: number } | null => {
    if (
      !(event.target instanceof Element) ||
      event.target.closest('a,textarea,[role="separator"]')
    ) {
      return null
    }
    const cell = event.target.closest('[data-csv-row]')
    if (!cell) {
      return null
    }
    const row = Number(cell.getAttribute('data-csv-row'))
    const column = Number(cell.getAttribute('data-csv-column'))
    return Number.isInteger(row) && Number.isInteger(column) ? { row, column } : null
  }

  const totalWidth = columns.getTotalSize()
  const gridTemplate = `${rowNumberWidth}px ${Math.max(0, (virtualColumns[0]?.start ?? rowNumberWidth) - rowNumberWidth)}px ${virtualColumns.map((column) => `${column.size}px`).join(' ')} ${Math.max(0, totalWidth - (virtualColumns.at(-1)?.end ?? rowNumberWidth))}px`
  return (
    <>
      <div
        ref={scrollRef}
        data-testid="csv-scroll"
        className="relative min-h-0 flex-1 overflow-auto scrollbar-editor font-mono text-xs"
        onScroll={(event) => {
          saveScroll(event.currentTarget, windowStart)
          if (!interaction?.editing) {
            return
          }
          const position = interaction.editing.position
          const viewport = event.currentTarget.getBoundingClientRect()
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
        }}
      >
        <div
          ref={gridRef}
          role={interaction ? 'grid' : 'table'}
          data-testid="csv-grid"
          data-csv-owner={interaction?.ownerId}
          tabIndex={interaction ? 0 : undefined}
          aria-label={interaction ? t('csv.editor', 'CSV editor') : undefined}
          aria-activedescendant={
            activeMounted ? `${gridId}-${active.row}-${active.column}` : undefined
          }
          onKeyDown={(event) => interaction?.keyDown(event, () => moveWindow(0))}
          onCopy={interaction?.copy}
          onPaste={interaction?.paste}
          onPointerDown={(event) => {
            const cell = pointerCell(event)
            if (!interaction || !cell || event.button !== 0) {
              return
            }
            event.preventDefault()
            if (interaction.select(cell.row, cell.column, event.shiftKey)) {
              dragging.current = true
              focusGrid()
            }
          }}
          onPointerMove={(event) => {
            const cell = pointerCell(event)
            if (interaction && dragging.current && cell) {
              interaction.select(cell.row, cell.column, true)
            }
          }}
          aria-rowcount={rowCount + 1}
          aria-colcount={columnCount + 1}
          className="relative min-w-full outline-none"
          style={{ width: totalWidth }}
        >
          <div
            role="row"
            aria-rowindex={1}
            className="sticky top-0 z-10 grid bg-muted/90 backdrop-blur"
            style={{ gridTemplateColumns: gridTemplate, height: CSV_ROW_HEIGHT }}
          >
            <div
              role="columnheader"
              aria-colindex={1}
              className="sticky left-0 z-20 flex items-center justify-end border-b border-r border-border/60 bg-muted px-2 font-normal text-muted-foreground"
            >
              #
            </div>
            <div aria-hidden="true" />
            {renderCells(0, header)}
            <div aria-hidden="true" />
          </div>
          <div
            className="relative"
            style={{ height: Math.max(0, rows.getTotalSize() - CSV_ROW_HEIGHT) }}
          >
            {virtualRows.map((virtualRow) => {
              const index = virtualRow.index + windowStart
              const row = getRow(index)
              return (
                <div
                  role="row"
                  aria-rowindex={index + 2}
                  aria-busy={row === undefined}
                  key={virtualRow.key}
                  data-index={index}
                  className="group absolute left-0 top-0 grid hover:bg-accent/40"
                  style={{
                    gridTemplateColumns: gridTemplate,
                    height: CSV_ROW_HEIGHT,
                    width: totalWidth,
                    transform: `translateY(${virtualRow.start - CSV_ROW_HEIGHT}px)`
                  }}
                >
                  <div
                    role="rowheader"
                    aria-colindex={1}
                    className="sticky left-0 z-10 flex items-center justify-end border-b border-r border-border/40 bg-background px-2 text-muted-foreground group-hover:bg-accent"
                  >
                    {index + 1}
                  </div>
                  <div aria-hidden="true" />
                  {renderCells(index + 1, row)}
                  <div aria-hidden="true" />
                </div>
              )
            })}
          </div>
        </div>
      </div>
      {rowCount > SCROLL_WINDOW_ROWS && (
        <CsvRowWindowControls rowCount={rowCount} windowStart={windowStart} onMove={moveWindow} />
      )}
    </>
  )
}
