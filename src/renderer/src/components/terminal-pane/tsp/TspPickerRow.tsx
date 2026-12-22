// One picker row (rows/cards/tree/timeline layouts) and its avatar mark and fact cells.
import { Check } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { toTspSpans, type TspSpan } from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { TspRichText } from './TspRichText'
import { TspNamedIcon } from './tsp-named-icon'
import type { TspPickerColumnView, TspPickerItemView, TspPickerMark } from './tsp-picker-props'
import { useTspBlobUrl } from './tsp-render-context'
import { TSP_TONE_DOT_CLASS, TSP_TONE_TEXT_CLASS } from './tsp-tone-classes'

export type TspPickerLayout = 'rows' | 'cards' | 'timeline' | 'tree' | 'tiles'

// Narrow sheets drop low-priority columns first (container queries on the list).
const COLUMN_VISIBILITY: readonly string[] = [
  'hidden @2xl:flex',
  'hidden @2xl:flex',
  'hidden @xl:flex',
  'hidden @lg:flex'
]

/** Narrow sheets drop low-priority columns first; heads and cells share it. */
export function tspPickerColumnVisibility(column: TspPickerColumnView): string {
  return COLUMN_VISIBILITY[column.priority] ?? 'flex'
}

const ROW_HEIGHT_CLASS: Readonly<Record<TspPickerLayout | 'snug', string>> = {
  rows: 'h-9',
  snug: 'h-7.5',
  cards: 'h-13.5',
  timeline: 'h-6.5',
  tree: 'h-6',
  tiles: 'h-9'
}

// Chips a row shows before folding the rest into `+N`.
const CHIP_LIMIT = 3
// The label never shrinks for chips; only a label wider than the row truncates.
const LABEL_CLASS = 'max-w-full shrink-0 truncate whitespace-pre'

const COMPACT_NUMBER = new Intl.NumberFormat('en', {
  notation: 'compact',
  maximumFractionDigits: 1
})

export function tspPickerRowHeightClass(layout: TspPickerLayout, snug: boolean): string {
  return layout === 'rows' && snug ? ROW_HEIGHT_CLASS.snug : ROW_HEIGHT_CLASS[layout]
}

export function TspPickerMarkView({
  mark,
  icon,
  className
}: {
  mark?: TspPickerMark
  icon?: string
  className?: string
}): React.JSX.Element | null {
  const blobUrl = useTspBlobUrl(mark?.blob)
  if (blobUrl) {
    return <img src={blobUrl} alt="" className={cn('size-5 shrink-0 rounded-md', className)} />
  }
  const named = mark?.icon ?? icon
  if (named) {
    return (
      <span
        className={cn(
          'flex size-5 shrink-0 items-center justify-center text-muted-foreground',
          className
        )}
      >
        <TspNamedIcon name={named} className="size-4" />
      </span>
    )
  }
  if (!mark) {
    return null
  }
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-3xs font-semibold text-muted-foreground uppercase',
        className
      )}
    >
      {mark.text.slice(0, 2)}
    </span>
  )
}

function formatElapsed(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) {
    return `${seconds}s`
  }
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) {
    return `${minutes}m`
  }
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`
}

function FactCell({
  column,
  value
}: {
  column: TspPickerColumnView
  value: unknown
}): React.JSX.Element {
  const locale = useIntlLocale()
  let content: React.ReactNode = null
  if (typeof value === 'number' && column.format === 'bar') {
    content = (
      <span className="h-1 w-full overflow-hidden rounded-full bg-muted">
        <span
          className="block h-full rounded-full bg-muted-foreground"
          style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }}
        />
      </span>
    )
  } else if (typeof value === 'number') {
    content =
      column.format === 'elapsed'
        ? formatElapsed(value)
        : column.format === 'time'
          ? new Date(value).toLocaleDateString(locale, { month: 'short', day: 'numeric' })
          : COMPACT_NUMBER.format(value)
  } else {
    const spans = toTspSpans(value)
    content = spans.length > 0 ? <TspRichText spans={spans} className="whitespace-pre" /> : null
  }
  return (
    <span
      data-column={column.id}
      className={cn(
        'w-12 shrink-0 items-center justify-end text-right text-xs tabular-nums',
        column.format === 'dim' || column.format === 'time' || column.format === 'elapsed'
          ? 'text-muted-foreground/70'
          : 'text-muted-foreground',
        tspPickerColumnVisibility(column)
      )}
      style={column.min ? { minWidth: `${column.min}ch` } : undefined}
    >
      {content}
    </span>
  )
}

/** Label spans with search hits marked; a `mono` label dims its prefix up to the last `/`. */
function ItemLabel({ item }: { item: TspPickerItemView }): React.JSX.Element {
  const plain = item.label.map((span) => span.t).join('')
  if (item.hits.length === 0 && !(item.mono && plain.includes('/'))) {
    return <TspRichText spans={item.label} className={LABEL_CLASS} />
  }
  const tailStart = item.mono ? plain.lastIndexOf('/') + 1 : 0
  const cuts = new Set([0, plain.length, tailStart])
  for (const [from, to] of item.hits) {
    cuts.add(Math.max(0, Math.min(plain.length, from)))
    cuts.add(Math.max(0, Math.min(plain.length, to)))
  }
  const points = [...cuts].sort((a, b) => a - b)
  const spans: TspSpan[] = []
  for (let index = 0; index + 1 < points.length; index++) {
    const [from, to] = [points[index], points[index + 1]]
    const hit = item.hits.some(([a, b]) => a <= from && b >= to)
    const tokens = [from < tailStart ? 'muted' : '', hit ? 'strong' : ''].filter(Boolean)
    spans.push({ t: plain.slice(from, to), s: tokens.join(' ') || undefined })
  }
  return <TspRichText spans={spans} className={LABEL_CLASS} />
}

/** Chips and badges after the label: the label keeps its room, the rest clip and fold into `+N`. */
function ItemChips({ item }: { item: TspPickerItemView }): React.JSX.Element | null {
  if (item.chips.length === 0 && item.badges.length === 0) {
    return null
  }
  // Active chips first; the rest fold into one count with their names as its tooltip.
  const chips = [...item.chips.filter((chip) => chip.on), ...item.chips.filter((chip) => !chip.on)]
  const shown = chips.slice(0, CHIP_LIMIT)
  const folded = chips.slice(CHIP_LIMIT)
  return (
    <span className="flex min-w-0 shrink-[8] items-center gap-1 overflow-hidden font-sans">
      {shown.map((chip) => (
        <span
          key={chip.text}
          className={cn(
            // Chips ellipsize before they clip; the label beside them never shrinks.
            'min-w-0 truncate rounded-full border px-1.5 text-3xs leading-4',
            chip.on
              ? 'border-border bg-secondary text-secondary-foreground'
              : 'border-transparent text-muted-foreground/70',
            chip.auto && 'italic'
          )}
        >
          {chip.text}
        </span>
      ))}
      {folded.length > 0 ? (
        <span
          title={folded.map((chip) => chip.text).join(', ')}
          className="shrink-0 text-3xs leading-4 text-muted-foreground/70"
        >
          +{folded.length}
        </span>
      ) : null}
      {item.badges.map((badge) => (
        <span
          key={badge.text}
          title={badge.title}
          className={cn(
            'shrink-0 rounded-sm bg-muted px-1 text-3xs leading-4 text-muted-foreground',
            badge.tone && TSP_TONE_TEXT_CLASS[badge.tone]
          )}
        >
          {badge.text}
        </span>
      ))}
    </span>
  )
}

export function TspPickerRow({
  item,
  layout,
  snug,
  columns,
  selected,
  current,
  onPress
}: {
  item: TspPickerItemView
  layout: TspPickerLayout
  snug: boolean
  columns: readonly TspPickerColumnView[]
  selected: boolean
  current: boolean
  onPress: (item: TspPickerItemView) => void
}): React.JSX.Element {
  const t = useTranslate()
  const disabled = item.disabled !== undefined
  const cards = layout === 'cards'
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      data-tsp-item={item.id}
      data-selected={selected}
      title={item.disabled || item.title}
      className={cn(
        'jump-palette-item flex shrink-0 cursor-pointer items-center gap-2.5 rounded-md border border-transparent px-2.5 text-sm text-popover-foreground transition-colors select-none',
        tspPickerRowHeightClass(layout, snug),
        !selected && 'hover:bg-accent/60',
        disabled && 'cursor-default opacity-50 hover:bg-transparent',
        item.tone && TSP_TONE_TEXT_CLASS[item.tone]
      )}
      style={item.depth > 0 ? { paddingLeft: `${0.625 + item.depth * 1}rem` } : undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        if (!disabled) {
          onPress(item)
        }
      }}
    >
      {item.dot ? (
        <span className={cn('size-2 shrink-0 rounded-full', TSP_TONE_DOT_CLASS[item.dot])} />
      ) : null}
      <TspPickerMarkView mark={item.mark} icon={item.icon} className={cn(cards && 'size-7')} />
      <span
        className={cn('flex min-w-0 flex-1', cards ? 'flex-col gap-0.5' : 'items-center gap-2')}
      >
        <span
          className={cn(
            'flex min-w-0 items-center gap-1.5 overflow-hidden',
            item.mono && 'font-mono text-xs'
          )}
        >
          <ItemLabel item={item} />
          {current ? (
            <Check
              aria-label={t('components.terminal-pane.tsp.picker.current', 'Current')}
              className="size-3.5 shrink-0 text-foreground"
            />
          ) : null}
          <ItemChips item={item} />
        </span>
        {item.detail.length > 0 ? (
          <TspRichText
            spans={item.detail}
            className={cn(
              'min-w-0 truncate whitespace-pre text-muted-foreground',
              cards ? 'text-xs' : 'shrink text-xs'
            )}
          />
        ) : null}
      </span>
      {columns.map((column) => (
        <FactCell key={column.id} column={column} value={item.facts[column.id]} />
      ))}
    </div>
  )
}
