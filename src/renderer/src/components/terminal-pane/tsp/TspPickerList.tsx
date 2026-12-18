// A picker's list: group heads, rows, the program's selection kept in view, and `window` placeholders that ask for `range`.
import { useLayoutEffect, useRef } from 'react'
import { cn } from '@/lib/class-names'
import { TspRichText } from './TspRichText'
import type { TspPickerColumnView, TspPickerEntry, TspPickerItemView } from './tsp-picker-props'
import { TspPickerRow, tspPickerColumnVisibility, type TspPickerLayout } from './TspPickerRow'

// The row height as a length, so `window` placeholders span exactly the rows they stand for.
const ROW_HEIGHT_VAR: Readonly<Record<TspPickerLayout | 'snug', string>> = {
  rows: '[--tsp-picker-row:--spacing(9)]',
  snug: '[--tsp-picker-row:--spacing(7.5)]',
  cards: '[--tsp-picker-row:--spacing(13.5)]',
  timeline: '[--tsp-picker-row:--spacing(6.5)]',
  tree: '[--tsp-picker-row:--spacing(6)]',
  tiles: '[--tsp-picker-row:--spacing(9)]'
}

export type TspPickerListProps = {
  entries: readonly TspPickerEntry[]
  layout: TspPickerLayout
  snug: boolean
  columns: readonly TspPickerColumnView[]
  selected: string | undefined
  current: ReadonlySet<string>
  window: { at: number; size: number } | undefined
  onPress: (item: TspPickerItemView) => void
  onRange: (from: number, to: number) => void
}

/** Keeps `target` inside `box` by scrolling `box` alone (never its ancestors). */
function scrollWithin(box: HTMLElement, target: HTMLElement): void {
  const boxRect = box.getBoundingClientRect()
  const rect = target.getBoundingClientRect()
  if (rect.top < boxRect.top) {
    box.scrollTop -= boxRect.top - rect.top
  } else if (rect.bottom > boxRect.bottom) {
    box.scrollTop += rect.bottom - boxRect.bottom
  }
}

export function TspPickerList({
  entries,
  layout,
  snug,
  columns,
  selected,
  current,
  window,
  onPress,
  onRange
}: TspPickerListProps): React.JSX.Element {
  const listRef = useRef<HTMLDivElement>(null)
  const lastRange = useRef('')
  const loaded = entries.length
  const at = window?.at ?? 0
  const after = window ? Math.max(0, window.size - at - loaded) : 0

  useLayoutEffect(() => {
    const box = listRef.current
    const row = selected
      ? box?.querySelector<HTMLElement>(`[data-tsp-item="${CSS.escape(selected)}"]`)
      : null
    if (box && row) {
      scrollWithin(box, row)
    }
  }, [selected, entries])

  const requestVisibleRange = (): void => {
    const box = listRef.current
    const rowHeight = box?.querySelector<HTMLElement>('[data-tsp-item]')?.offsetHeight ?? 0
    if (!box || !window || rowHeight <= 0) {
      return
    }
    const first = Math.floor(box.scrollTop / rowHeight)
    const last = Math.min(window.size, Math.ceil((box.scrollTop + box.clientHeight) / rowHeight))
    if (first >= at && last <= at + loaded) {
      return
    }
    const key = `${first}:${last}`
    if (key !== lastRange.current) {
      lastRange.current = key
      onRange(first, last)
    }
  }

  const placeholder = (rows: number): React.JSX.Element | null =>
    rows > 0 ? (
      <div
        data-tsp-placeholder=""
        aria-hidden
        className="shrink-0"
        style={{ height: `calc(${rows} * var(--tsp-picker-row))` }}
      />
    ) : null

  return (
    <div
      ref={listRef}
      role="listbox"
      data-tsp-picker-list=""
      onScroll={window ? requestVisibleRange : undefined}
      className={cn(
        'scrollbar-sleek @container flex min-h-0 flex-1 flex-col overflow-y-auto p-1.5',
        ROW_HEIGHT_VAR[snug && layout === 'rows' ? 'snug' : layout]
      )}
    >
      {columns.some((column) => column.head) ? (
        <div
          aria-hidden
          className="sticky top-0 z-10 -mt-1.5 flex h-7 border-x border-transparent shrink-0 items-end justify-end gap-2.5 bg-popover px-2.5 pb-1 text-2xs font-medium text-muted-foreground"
        >
          {columns.map((column) => (
            <span
              key={column.id}
              className={cn('w-12 shrink-0 justify-end', tspPickerColumnVisibility(column))}
              style={column.min ? { minWidth: `${column.min}ch` } : undefined}
            >
              {column.head}
            </span>
          ))}
        </div>
      ) : null}
      {placeholder(at)}
      {entries.map((entry) =>
        entry.type === 'group' ? (
          <div
            key={`group:${entry.key}`}
            className="flex h-7 shrink-0 items-end gap-1.5 px-2.5 pb-1 text-2xs font-semibold tracking-wider text-muted-foreground uppercase first:h-6"
          >
            <TspRichText spans={entry.label} />
            {entry.count !== undefined ? (
              <span className="font-normal tabular-nums opacity-70">{entry.count}</span>
            ) : null}
          </div>
        ) : (
          <TspPickerRow
            key={entry.item.id}
            item={entry.item}
            layout={layout}
            snug={snug}
            columns={columns}
            selected={entry.item.id === selected}
            current={current.has(entry.item.id)}
            onPress={onPress}
          />
        )
      )}
      {placeholder(after)}
    </div>
  )
}
