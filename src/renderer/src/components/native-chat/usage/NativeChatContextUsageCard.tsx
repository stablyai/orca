import { useId, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  contextUsageRingReadout,
  formatContextTokenCountFixed,
  keyContextUsageRows,
  type ContextUsageCacheSplit,
  type ContextUsageRow,
  type NativeChatContextUsageSummary
} from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import {
  CONTEXT_SLOT_COLOR,
  contextUsageChildLabel,
  contextUsageRowLabel,
  formatContextPercent,
  type NativeChatContextUsageReading
} from './native-chat-context-usage-presentation'

/** Fixed number columns, so rows, their children and the cache split line up. */
const ROW_GRID = 'grid w-full grid-cols-[0.5rem_minmax(0,1fr)_3.25rem_3rem] items-center gap-x-2'

type BarSegment = { key: string; color: string; tokens: number }

/** Segments split the filled part between them, so their gaps and minimum widths never lengthen it. */
function SegmentedBar({
  segments,
  filled,
  label,
  className
}: {
  segments: readonly BarSegment[]
  /** Percentage of the track the segments cover together. */
  filled: number
  label: string
  className?: string
}): React.JSX.Element {
  return (
    <div
      role="img"
      aria-label={label}
      className={cn('h-1.5 overflow-hidden rounded-full bg-muted', className)}
    >
      <div className="flex h-full gap-0.5" style={{ width: `${filled}%` }}>
        {segments.map(({ key, color, tokens }) => (
          <span key={key} className={cn('min-w-0.5 basis-0', color)} style={{ flexGrow: tokens }} />
        ))}
      </div>
    </div>
  )
}

function RowDot({ row }: { row: ContextUsageRow }): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn(
        'size-2 rounded-full',
        row.kind === 'used' && CONTEXT_SLOT_COLOR[row.slot],
        (row.kind === 'buffer' || row.kind === 'free') && 'border border-muted-foreground/60'
      )}
    />
  )
}

function ContextUsageRowItem({ row }: { row: ContextUsageRow }): React.JSX.Element {
  const t = useTranslate()
  const childrenId = useId()
  const [open, setOpen] = useState(false)
  const cells = (
    <>
      <RowDot row={row} />
      <span className="flex min-w-0 items-center gap-1">
        <span
          className={cn(
            'truncate',
            row.kind === 'used' ? 'text-foreground' : 'text-muted-foreground'
          )}
        >
          {contextUsageRowLabel(row, t)}
        </span>
        {row.children ? (
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
              open && 'rotate-90'
            )}
          />
        ) : null}
      </span>
      <span className="text-right tabular-nums text-foreground">
        {formatContextTokenCountFixed(row.tokens)}
      </span>
      {/* Deferred rows sit outside the window, so they have no share of it. */}
      <span className="text-right tabular-nums text-muted-foreground">
        {row.kind === 'deferred' ? null : `${formatContextPercent(row.percentage)}%`}
      </span>
    </>
  )
  if (!row.children) {
    return <li className={cn(ROW_GRID, 'py-0.5')}>{cells}</li>
  }
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={childrenId}
        className={cn(
          ROW_GRID,
          'rounded-sm py-0.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring'
        )}
        // Reading the breakdown must not pull focus out of the composer.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((previous) => !previous)}
      >
        {cells}
      </button>
      <Collapse open={open} id={childrenId}>
        <ul className="pb-1">
          {keyContextUsageRows(row.children).map(({ key, row: child }) => (
            <ChildRow key={key} name={contextUsageChildLabel(child, t)} tokens={child.tokens} />
          ))}
          {row.childrenRest ? (
            <ChildRow
              name={t('components.native-chat.contextUsage.children.rest', '{{count}} more', {
                count: row.childrenRest.count,
                defaultValue_one: '{{count}} more'
              })}
              tokens={row.childrenRest.tokens}
            />
          ) : null}
        </ul>
      </Collapse>
    </li>
  )
}

function ChildRow({ name, tokens }: { name: string; tokens: number }): React.JSX.Element {
  return (
    <li className={cn(ROW_GRID, 'py-0.5 text-muted-foreground')}>
      <span className="col-start-2 truncate" title={name}>
        {name}
      </span>
      <span className="text-right tabular-nums">{formatContextTokenCountFixed(tokens)}</span>
    </li>
  )
}

function CacheSplit({ cache }: { cache: ContextUsageCacheSplit }): React.JSX.Element {
  const t = useTranslate()
  const title = t('components.native-chat.contextUsage.cache.title', 'Cache reuse')
  const parts = [
    {
      key: 'reused',
      color: 'bg-context-cache-reused',
      name: t('components.native-chat.contextUsage.cache.reused', 'Reused from cache'),
      tokens: cache.reusedTokens,
      share: cache.reusedPercent
    },
    {
      key: 'fresh',
      color: 'bg-context-cache-fresh',
      name: t('components.native-chat.contextUsage.cache.fresh', 'New input this step'),
      tokens: cache.freshTokens,
      share: cache.freshPercent
    }
  ]
  return (
    <section aria-label={title} className="mt-3 border-t border-border pt-3 text-xs">
      <h3 className="font-medium text-foreground">{title}</h3>
      <SegmentedBar
        segments={parts.filter(({ tokens }) => tokens > 0)}
        filled={100}
        label={parts.map(({ name, share }) => `${name} ${formatContextPercent(share)}%`).join(', ')}
        className="my-2"
      />
      <ul>
        {parts.map(({ key, color, name, tokens, share }) => (
          <li key={key} className={cn(ROW_GRID, 'py-0.5')}>
            <span aria-hidden className={cn('size-2 rounded-full', color)} />
            <span className="truncate text-foreground">{name}</span>
            <span className="text-right tabular-nums text-foreground">
              {formatContextTokenCountFixed(tokens)}
            </span>
            <span className="text-right tabular-nums text-muted-foreground">
              {formatContextPercent(share)}%
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function UsageDetails({
  usage,
  label
}: {
  usage: NativeChatContextUsageSummary
  label: string
}): React.JSX.Element {
  const t = useTranslate()
  const rows = keyContextUsageRows(usage.rows)
  const counted = rows.filter(({ row }) => row.kind !== 'deferred')
  const deferred = rows.filter(({ row }) => row.kind === 'deferred')
  const used = counted.filter(({ row }) => row.kind === 'used')
  // A provider that states only a percentage has no rows to draw.
  const segments =
    used.length > 0
      ? used.map(({ key, row }) => ({
          key,
          color: CONTEXT_SLOT_COLOR[row.slot],
          tokens: row.tokens
        }))
      : [{ key: 'used', color: CONTEXT_SLOT_COLOR.other, tokens: 1 }]
  const note = usage.breakdownEstimated
    ? t(
        'components.native-chat.contextUsage.breakdownEstimated',
        'Categories are estimates, scaled to actual usage.'
      )
    : usage.estimated
      ? t('components.native-chat.contextUsage.estimated', 'Estimated from the last response.')
      : null
  return (
    <>
      {usage.usedTokens !== null && usage.windowTokens !== null ? (
        <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
          {`${formatContextTokenCountFixed(usage.usedTokens)} / ${formatContextTokenCountFixed(usage.windowTokens)}`}
        </p>
      ) : null}
      <SegmentedBar
        segments={segments}
        filled={contextUsageRingReadout(usage).filled}
        label={label}
        className="mt-2"
      />
      {counted.length > 0 ? (
        <ul className="mt-3 text-xs">
          {counted.map(({ key, row }) => (
            <ContextUsageRowItem key={key} row={row} />
          ))}
        </ul>
      ) : null}
      {deferred.length > 0 ? (
        <div className="mt-3 border-t border-border pt-3">
          <p className="text-2xs text-muted-foreground">
            {t(
              'components.native-chat.contextUsage.deferredNote',
              'Loaded on demand. Not counted in the used total.'
            )}
          </p>
          <ul className="mt-1.5 text-xs">
            {deferred.map(({ key, row }) => (
              <ContextUsageRowItem key={key} row={row} />
            ))}
          </ul>
        </div>
      ) : null}
      {usage.cache ? <CacheSplit cache={usage.cache} /> : null}
      {note ? <p className="mt-3 text-2xs text-muted-foreground">{note}</p> : null}
    </>
  )
}

/** The ring's card: the window's breakdown and how much of the newest request the cache served. */
export function NativeChatContextUsageCard({
  usage,
  label
}: {
  usage: NativeChatContextUsageReading
  label: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="scrollbar-sleek max-h-(--radix-popover-content-available-height) overflow-y-auto p-4">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium text-foreground">
          {t('components.native-chat.contextUsage.windowTitle', 'Context window')}
        </span>
        {usage === 'pending' ? null : (
          <span className="tabular-nums text-foreground">
            {t('components.native-chat.contextUsage.usedPercent', '{{percent}}% used', {
              percent: formatContextPercent(usage.percentage)
            })}
          </span>
        )}
      </div>
      {usage === 'pending' ? (
        <p className="mt-1 text-xs text-muted-foreground">{label}</p>
      ) : (
        <UsageDetails usage={usage} label={label} />
      )}
    </div>
  )
}
