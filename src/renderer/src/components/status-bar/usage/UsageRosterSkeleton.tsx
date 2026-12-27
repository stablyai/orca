import React from 'react'
import { menuItemVariants } from '@/components/ui/menu-item'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ProviderIcon } from './provider-usage-labels'
import { ROW_LIMITS_CLASS } from './UsageRosterRowSummary'
import type { UsageRowShape } from './usage-row-shape'

export const USAGE_WAITING_BAR = 'block shrink-0 rounded bg-muted-foreground/15'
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

export const usageWaitingWidths = (index: number): readonly [time: number, name: number] =>
  WIDTHS[index % WIDTHS.length] ?? WIDTHS[0]

/** A row that waits: a known agent's shape, or null when no agent is known yet. */
export type WaitingUsageRow = { key: string; shape: UsageRowShape | null; height?: number }

/** Quiet bars where a machine's names or numbers will land. */
export function UsageWaitingBars({
  className,
  children
}: {
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <span aria-hidden="true" className={cn(REVEAL, 'shrink-0', className)}>
      <span className="flex animate-pulse items-center gap-2.5 motion-reduce:animate-none">
        {children}
      </span>
    </span>
  )
}

function SkeletonRow({
  row: { shape, height },
  index
}: {
  row: WaitingUsageRow
  index: number
}): React.JSX.Element {
  const [timeWidth, nameWidth] = usageWaitingWidths(index)
  return (
    <div
      aria-hidden="true"
      data-usage-waiting-row={shape?.provider ?? ''}
      // The loaded row's own classes, so its icon keeps the same size and color.
      className={menuItemVariants()}
      style={{ height }}
    >
      <div className="col-span-3 grid grid-cols-subgrid items-center gap-x-2">
        <div className="flex min-w-0 items-center gap-2.5 max-[480px]:col-span-full">
          {shape ? (
            <>
              <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
                <ProviderIcon provider={shape.provider} />
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px] leading-5 font-medium text-foreground">
                {shape.name}
              </span>
            </>
          ) : (
            <UsageWaitingBars>
              <span className={cn(USAGE_WAITING_BAR, 'size-5 rounded-md')} />
              <span className={cn(USAGE_WAITING_BAR, 'h-2.5')} style={{ width: nameWidth }} />
            </UsageWaitingBars>
          )}
        </div>
        <div className={ROW_LIMITS_CLASS}>
          {Array.from({ length: Math.max(1, shape?.limitCount ?? 2) }, (_, line) => (
            <div
              key={line}
              className="col-span-full grid min-h-5 grid-cols-subgrid items-center py-0.5"
            >
              <UsageWaitingBars className="justify-self-end max-[480px]:justify-self-start">
                <span className={cn(USAGE_WAITING_BAR, 'h-2 w-4')} />
                <span className={cn(USAGE_WAITING_BAR, 'h-1 w-[72px] rounded-full')} />
              </UsageWaitingBars>
              <UsageWaitingBars className="justify-self-end">
                <span className={cn(USAGE_WAITING_BAR, 'h-2')} style={{ width: timeWidth }} />
              </UsageWaitingBars>
            </div>
          ))}
        </div>
      </div>
      <span className="size-3.5 shrink-0" />
    </div>
  )
}

/** What follows the answered rows: the waiting ones, or a line saying a settled machine has none. */
export function UsageRosterRest({
  isLoading,
  isEmpty,
  rows
}: {
  isLoading: boolean
  isEmpty: boolean
  rows: readonly WaitingUsageRow[]
}): React.JSX.Element | null {
  const t = useTranslate()
  if (isLoading) {
    return (
      <>
        {rows.map((row, index) => (
          <SkeletonRow key={row.key} row={row} index={index} />
        ))}
      </>
    )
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
      <span
        aria-hidden="true"
        className={cn(USAGE_WAITING_BAR, REVEAL, 'h-2 min-w-0 flex-1 shrink')}
      />
    </span>
  )
}
