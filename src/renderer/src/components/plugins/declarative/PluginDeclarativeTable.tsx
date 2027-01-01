import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, ArrowUpDown, Check } from 'lucide-react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type { PluginDeclarativeProps } from '#shared/plugins/declarative/plugin-declarative-catalog'
import { usePluginDeclarativeHostValue } from './plugin-declarative-host-value'
import type { PluginDeclarativeEmit } from './PluginDeclarativeControls'
import { nextTableRow, nextTableSelection } from './plugin-declarative-table-selection'
import { PluginDeclarativeRelativeTimeText } from './PluginDeclarativeRelativeTime'
import {
  PLUGIN_TABLE_MIN_WIDTHS,
  pluginTableVisibleColumns
} from '#shared/plugins/declarative/plugin-declarative-table-columns'

type TableProps = PluginDeclarativeProps<'Table'>
type Column = TableProps['columns'][number]
type Cell = TableProps['rows'][number]['cells'][string]

const ROW_HEIGHT = 32
// Rows from the end that ask for more, so the next page lands before the person reaches it.
const LOAD_MORE_THRESHOLD = 10
const COLUMN_WIDTH: Record<NonNullable<Column['width']>, string> = {
  auto: 'minmax(0,1fr)',
  xs: '4rem',
  sm: '6rem',
  md: '9rem',
  lg: '14rem'
}

function isFlexible(column: Column): boolean {
  return (column.width ?? 'auto') === 'auto'
}

function minColumnWidth(column: Column): string {
  return isFlexible(column)
    ? PLUGIN_TABLE_MIN_WIDTHS[column.minWidth ?? 'auto']
    : COLUMN_WIDTH[column.width ?? 'auto']
}

function gridTrack(column: Column): string {
  return isFlexible(column) ? `minmax(${minColumnWidth(column)},1fr)` : minColumnWidth(column)
}

const IS_MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')

function CellValue({ value }: { value: Cell | undefined }): React.ReactNode {
  const t = useTranslate()
  if (value === true) {
    return (
      <Check
        className="size-4"
        aria-label={t('auto.components.plugins.declarative.Table.yes', 'Yes')}
      />
    )
  }
  if (typeof value === 'object' && value !== null) {
    return (
      <span className="truncate">
        <PluginDeclarativeRelativeTimeText at={value.at} format={value.format} />
      </span>
    )
  }
  if (value === false || value === null || value === undefined || value === '') {
    return <span className="text-muted-foreground">{value === false ? '' : '–'}</span>
  }
  // The full text on hover, since narrow columns cut it.
  return (
    <span className="truncate" title={String(value)}>
      {String(value)}
    </span>
  )
}

function SortGlyph({ direction }: { direction: 'asc' | 'desc' | null }): React.JSX.Element {
  const Glyph = direction === 'asc' ? ArrowUp : direction === 'desc' ? ArrowDown : ArrowUpDown
  return <Glyph aria-hidden className="size-3 shrink-0" />
}

function ColumnHeader({
  column,
  direction,
  onSort
}: {
  column: Column
  direction: 'asc' | 'desc' | null
  onSort: (() => void) | undefined
}): React.JSX.Element {
  const label = (
    <span className="truncate" title={column.label}>
      {column.label}
    </span>
  )
  return (
    <div
      role="columnheader"
      aria-sort={
        direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : undefined
      }
      data-align={column.align ?? 'start'}
      className="flex min-w-0 items-center px-2 text-2xs font-semibold tracking-wider text-muted-foreground uppercase data-[align=center]:justify-center data-[align=end]:justify-end"
    >
      {onSort ? (
        <button
          type="button"
          tabIndex={-1}
          className="flex min-w-0 cursor-pointer items-center gap-1 uppercase hover:text-foreground"
          onClick={onSort}
        >
          {label}
          <SortGlyph direction={direction} />
        </button>
      ) : (
        label
      )}
    </div>
  )
}

function useMeasuredWidth(rootRef: RefObject<HTMLDivElement | null>): number {
  // Infinity until measured, so a table first draws every column (and tests without layout do).
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY)
  useEffect(() => {
    const root = rootRef.current
    if (!root || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) {
        setWidth(entry.contentRect.width)
      }
    })
    observer.observe(root)
    return () => observer.disconnect()
  }, [rootRef])
  return width
}

/** Pull-based paging: ask once per list of `rows`, when the end comes near; a changed list may ask again. */
function useLoadMoreNearEnd({
  rows,
  nearEnd,
  loading,
  hasMore,
  loadMore,
  emit
}: {
  rows: TableProps['rows']
  nearEnd: boolean
  loading: boolean | undefined
  hasMore: boolean | undefined
  loadMore: string | undefined
  emit: PluginDeclarativeEmit
}): void {
  const requestedForRef = useRef<string | null>(null)
  const listSignature = `${rows.length}:${rows[0]?.key ?? ''}`
  useEffect(() => {
    // A plugin may swap in placeholder rows while loading; that is not a new list.
    if (loading) {
      return
    }
    if (requestedForRef.current !== listSignature) {
      requestedForRef.current = null
    }
    if (loadMore && hasMore && nearEnd && requestedForRef.current === null) {
      requestedForRef.current = listSignature
      emit(loadMore, [])
    }
  }, [emit, hasMore, listSignature, loadMore, loading, nearEnd])
}

/**
 * Rows scroll inside the table and only those in view are drawn. Focus stays on the grid and arrow
 * keys move an active row (announced through aria-activedescendant), so virtual rows need no focus.
 */
export function PluginDeclarativeTable({
  props,
  emit
}: {
  props: TableProps
  emit: PluginDeclarativeEmit
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const mode = props.selectionMode ?? 'none'
  const { rows } = props
  const rootRef = useRef<HTMLDivElement | null>(null)
  const width = useMeasuredWidth(rootRef)
  const columns = pluginTableVisibleColumns(props.columns, width)
  const selectionCallback = props.onSelectionChange?.$callback
  const selection = usePluginDeclarativeHostValue<readonly string[]>({
    value: props.selected,
    defaultValue: props.defaultSelected,
    fallback: [],
    acked: props.$edit,
    actTarget: props,
    callback: selectionCallback,
    send: (callback, value, edit) => emit(callback, [{ keys: [...value] }], { edit })
  })
  const [active, setActive] = useState(0)
  const [anchor, setAnchor] = useState<string | null>(null)
  const activeIndex = Math.min(active, Math.max(0, rows.length - 1))
  const showLoading =
    props.loading === true || (props.hasMore === true && props.onLoadMore !== undefined)
  const getItemKey = useCallback((index: number) => rows[index]?.key ?? '#loading', [rows])
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: rows.length + (showLoading ? 1 : 0),
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    // The sticky header sits above the rows inside the scroller, one row tall.
    scrollMargin: ROW_HEIGHT,
    scrollPaddingStart: ROW_HEIGHT,
    getItemKey,
    overscan: 8
  })
  const items = virtualizer.getVirtualItems()
  const lastShown = items.at(-1)?.index ?? -1
  useLoadMoreNearEnd({
    rows,
    nearEnd: lastShown >= rows.length - LOAD_MORE_THRESHOLD,
    loading: props.loading,
    hasMore: props.hasMore,
    loadMore: props.onLoadMore?.$callback,
    emit
  })

  const template = columns.map(gridTrack).join(' ')
  // Header and rows share this floor, so they scroll sideways together and rows paint full width.
  const minWidth = `calc(${columns.map(minColumnWidth).join(' + ')})`
  const select = (key: string, toggle: boolean, extend: boolean): void => {
    const row = rows.find((entry) => entry.key === key)
    if (mode === 'none' || !row || row.disabled) {
      return
    }
    selection.change(
      nextTableSelection({ mode, selected: selection.value, rows, key, toggle, extend, anchor })
    )
    if (!extend) {
      setAnchor(key)
    }
  }
  const act = (key: string): void => {
    const action = props.onRowAction?.$callback
    if (action && !rows.find((row) => row.key === key)?.disabled) {
      emit(action, [{ key }])
    }
  }
  const sortBy = (column: Column): void => {
    const callback = props.onSortChange?.$callback
    if (!callback || !column.sortable) {
      return
    }
    const direction =
      props.sort?.column === column.key && props.sort.direction === 'asc' ? 'desc' : 'asc'
    emit(callback, [{ column: column.key, direction }])
  }

  return (
    <div
      ref={rootRef}
      role="grid"
      aria-label={props.label}
      aria-rowcount={rows.length + 1}
      aria-colcount={columns.length}
      aria-multiselectable={mode === 'multiple' || undefined}
      aria-activedescendant={rows.length > 0 ? `${id}-row-${activeIndex}` : undefined}
      tabIndex={0}
      className="group/grid isolate flex min-w-0 flex-col overflow-hidden rounded-md border border-border text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      onKeyDown={(event) => {
        const row = rows[activeIndex]
        if (event.key === 'Enter' && row) {
          event.preventDefault()
          act(row.key)
          return
        }
        if (event.key === ' ' && row) {
          event.preventDefault()
          select(row.key, true, false)
          return
        }
        const page = Math.max(
          1,
          Math.floor((scrollRef.current?.clientHeight ?? 0) / ROW_HEIGHT) - 1
        )
        const next = nextTableRow(event.key, activeIndex, rows.length, page)
        if (next !== null) {
          event.preventDefault()
          setActive(next)
          virtualizer.scrollToIndex(next)
          if (event.shiftKey && rows[next]) {
            select(rows[next].key, false, true)
          }
        }
      }}
    >
      <div
        ref={scrollRef}
        data-max-height={props.maxHeight ?? 'md'}
        className="scrollbar-sleek relative min-h-0 overflow-auto data-[max-height=lg]:max-h-[32rem] data-[max-height=md]:max-h-96 data-[max-height=sm]:max-h-64"
      >
        <div
          role="row"
          aria-rowindex={1}
          className="sticky top-0 z-10 grid h-8 border-b border-border bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))]"
          style={{ gridTemplateColumns: template, minWidth }}
        >
          {columns.map((column) => (
            <ColumnHeader
              key={column.key}
              column={column}
              direction={props.sort?.column === column.key ? props.sort.direction : null}
              onSort={column.sortable && props.onSortChange ? () => sortBy(column) : undefined}
            />
          ))}
        </div>
        {rows.length === 0 && !showLoading ? (
          <div className="px-2 py-3 text-center text-muted-foreground">
            {props.emptyText ?? t('auto.components.plugins.declarative.Table.empty', 'No rows')}
          </div>
        ) : (
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize(), minWidth }}>
            {items.map((item) => {
              const row = rows[item.index]
              if (!row) {
                return (
                  <div
                    key={item.key}
                    role="row"
                    className="absolute inset-x-0 flex items-center gap-2 px-2 text-muted-foreground"
                    style={{ top: item.start - ROW_HEIGHT, height: ROW_HEIGHT }}
                  >
                    <LoadingSpinner className="size-3.5" />
                    {t('auto.components.plugins.declarative.Table.loading', 'Loading more…')}
                  </div>
                )
              }
              const isSelected = selection.value.includes(row.key)
              return (
                <div
                  key={item.key}
                  id={`${id}-row-${item.index}`}
                  role="row"
                  aria-rowindex={item.index + 2}
                  aria-selected={mode === 'none' ? undefined : isSelected}
                  aria-disabled={row.disabled || undefined}
                  data-current={isSelected}
                  data-active={item.index === activeIndex}
                  className="absolute inset-x-0 grid cursor-default items-center border-b border-border/60 hover:bg-accent group-focus-visible/grid:data-[active=true]:ring-1 group-focus-visible/grid:data-[active=true]:ring-ring/40 group-focus-visible/grid:data-[active=true]:ring-inset data-[current=true]:bg-accent aria-disabled:opacity-50"
                  style={{
                    top: item.start - ROW_HEIGHT,
                    height: ROW_HEIGHT,
                    gridTemplateColumns: template
                  }}
                  onClick={(event) => {
                    setActive(item.index)
                    select(row.key, IS_MAC ? event.metaKey : event.ctrlKey, event.shiftKey)
                  }}
                  onDoubleClick={() => act(row.key)}
                >
                  {columns.map((column) => (
                    <div
                      key={column.key}
                      role="gridcell"
                      data-align={column.align ?? 'start'}
                      className="flex min-w-0 items-center px-2 text-foreground data-[align=center]:justify-center data-[align=end]:justify-end data-[align=end]:tabular-nums"
                    >
                      <CellValue value={row.cells[column.key]} />
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
