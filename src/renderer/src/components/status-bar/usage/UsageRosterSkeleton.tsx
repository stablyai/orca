import React from 'react'
import { menuItemVariants } from '@/components/ui/menu-item'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { StatusBarUsageMode } from '#shared/status-bar/status-bar-usage-mode'
import { ProviderIcon } from './provider-usage-labels'
import type { UsageRowShape } from './usage-row-shape'

const BAR = 'block shrink-0 rounded bg-muted-foreground/15'
// Why the delay: an answer within 300 ms shows no bars rather than a flash of them.
const REVEAL =
  'animate-in fade-in-0 fill-mode-backwards delay-300 duration-150 motion-reduce:duration-0'

/** Per row: the reset time's and an unknown name's width, so the bars read as text, not a grid. */
const WIDTHS = [
  [30, 62],
  [24, 44],
  [34, 78],
  [28, 56],
  [20, 50],
  [32, 40],
  [26, 70]
] as const

const ONE_LINE_ROW_PX = 40
const LIMIT_LINE_PX = 20
const LIMITS_PER_LINE = 3

/** A row that waits: a known agent's shape, or null when no agent is known yet. */
export type WaitingUsageRow = { key: string; shape: UsageRowShape | null; height?: number }

function Bars({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <span className={cn(REVEAL, 'shrink-0', className)}>
      <span className="flex animate-pulse items-center gap-2.5 motion-reduce:animate-none">
        {children}
      </span>
    </span>
  )
}

/** Bars per line of limits, laid out as the measured row wrapped them. */
function limitLines({ shape, height }: WaitingUsageRow): number[] {
  const count = shape?.limitCount ?? 0
  const lines =
    height !== undefined
      ? Math.max(0, Math.round((height - ONE_LINE_ROW_PX) / LIMIT_LINE_PX))
      : shape
        ? Math.ceil(count / LIMITS_PER_LINE)
        : 1
  const total = count || 2 * lines
  return Array.from({ length: lines }, (_, line) => Math.floor((total + lines - 1 - line) / lines))
}

function SkeletonRow({
  row,
  index,
  mode
}: {
  row: WaitingUsageRow
  index: number
  mode: StatusBarUsageMode
}): React.JSX.Element {
  const [timeWidth, nameWidth] = WIDTHS[index % WIDTHS.length] ?? WIDTHS[0]
  const { shape, height } = row
  const compact = mode === 'compact'
  return (
    <div
      aria-hidden="true"
      data-usage-waiting-row={shape?.provider ?? ''}
      // The loaded row's own classes, so its icon keeps the same size and color.
      className={cn(menuItemVariants(), 'w-full gap-3 rounded-none px-3.5 py-2.5')}
      style={{ height }}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center gap-2.5">
          {shape ? (
            <>
              <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
                <ProviderIcon provider={shape.provider} />
              </span>
              <span
                className={cn(
                  'flex shrink items-center text-[13px] font-medium text-foreground',
                  compact ? 'min-w-14' : 'min-w-0'
                )}
              >
                <span className="truncate">{shape.name}</span>
              </span>
            </>
          ) : (
            <Bars>
              <span className={cn(BAR, 'size-5 rounded-md')} />
              <span className={cn(BAR, 'h-2.5')} style={{ width: nameWidth }} />
            </Bars>
          )}
          {compact ? (
            <Bars className="ml-auto">
              <span className="flex items-center gap-2">
                <span className={cn(BAR, 'h-2')} style={{ width: timeWidth }} />
                <span className={cn(BAR, 'h-[5px] w-[30px] rounded-full')} />
                <span className="flex w-9 justify-end">
                  <span className={cn(BAR, 'h-2.5 w-6')} />
                </span>
              </span>
            </Bars>
          ) : (
            <Bars>
              <span className={cn(BAR, 'h-2 w-19')} />
            </Bars>
          )}
        </div>
        {compact
          ? null
          : limitLines(row).map((count, line) => (
              <Bars key={line} className="flex h-4 items-center pl-[30px]">
                {Array.from({ length: count }, (_, bar) => (
                  <span key={bar} className={cn(BAR, 'h-2', bar === 0 ? 'w-[70px]' : 'w-19')} />
                ))}
              </Bars>
            ))}
      </div>
      {compact ? <span className="size-3.5 shrink-0" /> : null}
    </div>
  )
}

/** Rows whose machine has not answered: names stay, and grey bars stand where its numbers will land. */
function UsageRosterSkeleton({
  rows,
  mode
}: {
  rows: readonly WaitingUsageRow[]
  mode: StatusBarUsageMode
}): React.JSX.Element {
  return (
    <>
      {rows.map((row, index) => (
        <SkeletonRow key={row.key} row={row} index={index} mode={mode} />
      ))}
    </>
  )
}

/** What follows the answered rows: the waiting ones, or a line saying a settled machine has none. */
export function UsageRosterRest({
  isLoading,
  isEmpty,
  rows,
  mode
}: {
  isLoading: boolean
  isEmpty: boolean
  rows: readonly WaitingUsageRow[]
  mode: StatusBarUsageMode
}): React.JSX.Element | null {
  const t = useTranslate()
  if (isLoading) {
    return <UsageRosterSkeleton rows={rows} mode={mode} />
  }
  return isEmpty ? (
    <div
      data-usage-empty=""
      className="flex h-10 items-center px-3.5 text-[11px] text-muted-foreground"
    >
      {t('auto.components.status.bar.UsageRosterPanel.noUsageData', 'No usage data')}
    </div>
  ) : null
}

/** A status bar chip that keeps its icon and width while its number waits. */
export function UsageWaitingChip({
  shape,
  width,
  compactBar
}: {
  shape: UsageRowShape
  width?: number
  compactBar: boolean
}): React.JSX.Element {
  return (
    <span
      data-usage-waiting-chip={shape.provider}
      className={cn(
        'inline-flex items-center',
        compactBar ? 'gap-[5px]' : 'gap-1.5',
        shape.dimmed && 'text-muted-foreground'
      )}
      style={{ width }}
    >
      <ProviderIcon provider={shape.provider} size={12} />
      {/* Why static: as StatusBarProviderSegment, a pulse here would redraw an unfocused window. */}
      <span aria-hidden="true" className={cn(BAR, REVEAL, 'h-2 min-w-0 flex-1 shrink')} />
    </span>
  )
}
