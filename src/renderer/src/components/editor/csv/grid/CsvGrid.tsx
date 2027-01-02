import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  type EditorTabViewStateOwner,
  EditorViewStateCache,
  setWithLRU
} from '@/lib/editor/view-state/editor-view-state-cache'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  useViewerPendingFocus,
  type ViewerFocusPane
} from '@/components/editor/commands/use-viewer-pending-focus'
import { csvSelectionBounds, type CsvCellPosition } from './csv-cell-selection'
import { CsvGridRowCells } from './CsvGridCell'
import type { CsvGridInteraction } from './csv-grid-interaction'
import type { CsvColumnWidths } from '@/lib/editor/csv/csv-column-width-preferences'

const ROW_HEIGHT = 28
// Keep the scroll surface below Chromium's layout extent limit.
const SCROLL_WINDOW_ROWS = 500_000
const csvScrollCache = new EditorViewStateCache<{
  top: number
  left: number
  windowStart: number
}>()

// A grid mounted in a hidden tab cannot scroll until it has a size.
function observeRectRestoringScroll(saved: {
  top: number
  left: number
}): typeof observeElementRect {
  // React can observe again after a suspend, when the user may have scrolled on.
  const restored = new WeakSet<object>()
  return (instance, report) =>
    observeElementRect(instance, (rect) => {
      const element = instance.scrollElement
      if (!restored.has(instance) && element && rect.height > 0) {
        restored.add(instance)
        element.scrollTo({ top: saved.top, left: saved.left })
        // A scroll clamped to where the element already is fires no event.
        instance.scrollOffset = instance.options.horizontal ? element.scrollLeft : element.scrollTop
      }
      report(rect)
    })
}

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
    cell.bottom > viewport.top + (position.row ? ROW_HEIGHT : 0) &&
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
  const intlLocale = useIntlLocale()
  const scrollRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const gridId = useId()
  const dragging = useRef(false)
  const scrolledFocusVersion = useRef(-1)
  const pendingEditScroll = useRef<CsvCellPosition | null>(null)
  const focusGrid = useCallback(() => gridRef.current?.focus({ preventScroll: true }), [])
  useViewerPendingFocus(focusPane, gridRef)
  const [savedScroll] = useState(() => scrollCacheKey && csvScrollCache.get(scrollCacheKey))
  const [observeRect] = useState(() =>
    savedScroll ? observeRectRestoringScroll(savedScroll) : observeElementRect
  )
  const [requestedWindowStart, setWindowStart] = useState(savedScroll ? savedScroll.windowStart : 0)
  const windowStart = Math.min(
    requestedWindowStart,
    Math.floor(Math.max(0, rowCount - 1) / SCROLL_WINDOW_ROWS) * SCROLL_WINDOW_ROWS
  )
  const [localWidths, setLocalWidths] = useState<CsvColumnWidths>({})
  const widthOverrides = columnWidths ?? localWidths
  const rowNumberWidth = Math.max(48, String(rowCount).length * 8 + 16)
  const widths = useMemo(() => {
    const result = Array.from({ length: columnCount }, () => 80)
    for (const row of [header, ...sampleRows.slice(0, 200)]) {
      row.forEach((cell, index) => {
        if (index < columnCount) {
          result[index] = Math.max(result[index]!, Math.min(320, cell.length * 7 + 24))
        }
      })
    }
    return result
  }, [header, sampleRows, columnCount])
  const rows = useVirtualizer({
    count: Math.min(SCROLL_WINDOW_ROWS, Math.max(0, rowCount - windowStart)),
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    initialOffset: savedScroll ? savedScroll.top : 0,
    observeElementRect: observeRect,
    overscan: 12,
    paddingStart: ROW_HEIGHT,
    scrollPaddingStart: ROW_HEIGHT,
    useFlushSync: false
  })
  const columns = useVirtualizer({
    horizontal: true,
    count: columnCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => widthOverrides[index] ?? widths[index] ?? 80,
    initialOffset: savedScroll ? savedScroll.left : 0,
    observeElementRect: observeRect,
    paddingStart: rowNumberWidth,
    scrollPaddingStart: rowNumberWidth,
    overscan: 2,
    useFlushSync: false
  })
  const appliedColumnWidthsRef = useRef<CsvColumnWidths | undefined>(columnWidths)
  useLayoutEffect(() => columns.measure(), [columns, widths])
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
      const nextWidth = columnWidths?.[index] ?? widths[index] ?? 80
      if (columns.itemSizeCache.get(index) !== nextWidth) {
        columns.resizeItem(index, nextWidth)
      }
    }
  }, [columnCount, columnWidths, columns, widths])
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
    columns.resizeItem(index, width ?? widths[index] ?? 80)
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
  const saveScroll = (element: HTMLDivElement, start: number): void => {
    if (scrollCacheKey) {
      const { scrollTop: top, scrollLeft: left } = element
      const scroll = { top, left, windowStart: start }
      setWithLRU(csvScrollCache, scrollCacheKey, scroll, undefined, viewStateOwner)
    }
  }
  const moveWindow = (start: number): void => {
    setWindowStart(start)
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ top: 0 })
      saveScroll(scrollRef.current, start)
    }
  }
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
            style={{ gridTemplateColumns: gridTemplate, height: ROW_HEIGHT }}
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
            style={{ height: Math.max(0, rows.getTotalSize() - ROW_HEIGHT) }}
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
                    height: ROW_HEIGHT,
                    width: totalWidth,
                    transform: `translateY(${virtualRow.start - ROW_HEIGHT}px)`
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
        <div className="flex items-center gap-2 border-t border-border px-3 py-1 text-xs text-muted-foreground">
          <Button
            variant="ghost"
            size="xs"
            disabled={windowStart === 0}
            onClick={() => moveWindow(Math.max(0, windowStart - SCROLL_WINDOW_ROWS))}
          >
            {t('csv.previousRows', 'Previous rows')}
          </Button>
          <span>
            {t('csv.rowWindow', 'Rows {{first}}–{{last}}', {
              first: (windowStart + 1).toLocaleString(intlLocale),
              last: Math.min(rowCount, windowStart + SCROLL_WINDOW_ROWS).toLocaleString(intlLocale)
            })}
          </span>
          <Button
            variant="ghost"
            size="xs"
            disabled={windowStart + SCROLL_WINDOW_ROWS >= rowCount}
            onClick={() => moveWindow(windowStart + SCROLL_WINDOW_ROWS)}
          >
            {t('csv.nextRows', 'Next rows')}
          </Button>
        </div>
      )}
    </>
  )
}
