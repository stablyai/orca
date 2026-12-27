import React from 'react'
import { cn } from '@/lib/class-names'
import type { UsageDetailsView } from '#shared/agent-usage/display/usage-details-view'
import { PooledUsageRing } from './PooledUsageRing'
import { USAGE_WAITING_BAR, UsageWaitingBars, usageWaitingWidths } from './UsageRosterSkeleton'
import { UsageEmptyChart } from './UsageTrendChart'

/** The chart's frame and caption, at the loaded chart's height, while its machine answers. */
export function UsageDetailsWaitingChart({
  view,
  ariaLabel
}: {
  view: UsageDetailsView
  ariaLabel: string
}): React.JSX.Element {
  return (
    <div data-usage-waiting-chart="" className="w-full">
      <div className="h-4" />
      <div className="relative flex h-[150px] items-center justify-center">
        {view === 'ring' ? (
          <>
            <PooledUsageRing
              pool={null}
              display="used"
              size={140}
              emptyLabel=""
              ariaLabel={ariaLabel}
            />
            <UsageWaitingBars className="absolute">
              <span className={cn(USAGE_WAITING_BAR, 'h-4 w-10')} />
            </UsageWaitingBars>
          </>
        ) : (
          <UsageEmptyChart ariaLabel={ariaLabel} />
        )}
      </div>
      <div className="mt-1.5 flex h-9 flex-col items-center justify-center gap-1.5">
        <UsageWaitingBars>
          <span className={cn(USAGE_WAITING_BAR, 'h-2.5 w-28')} />
        </UsageWaitingBars>
        <UsageWaitingBars>
          <span className={cn(USAGE_WAITING_BAR, 'h-2 w-36')} />
        </UsageWaitingBars>
      </div>
    </div>
  )
}

/** An account's row without its name: another machine's accounts are not these. */
export function UsageDetailsWaitingAccount({
  index,
  hasSecondLine
}: {
  index: number
  hasSecondLine: boolean
}): React.JSX.Element {
  const [, nameWidth] = usageWaitingWidths(index)
  return (
    <div
      aria-hidden="true"
      data-usage-waiting-account=""
      className={cn(
        'flex min-h-[44px] items-center px-3 py-1.5',
        index > 0 && 'border-t border-border/60'
      )}
    >
      {/* Unseen text in the loaded row's sizes, so the row is exactly as tall. */}
      <span className="invisible flex w-0 flex-col whitespace-pre">
        <span> </span>
        {hasSecondLine ? <span className="text-3xs leading-tight"> </span> : null}
      </span>
      <UsageWaitingBars className="mr-auto">
        <span className={cn(USAGE_WAITING_BAR, 'size-2 rounded-[2px]')} />
        <span className={cn(USAGE_WAITING_BAR, 'h-2.5')} style={{ width: 2 * nameWidth }} />
      </UsageWaitingBars>
      <UsageWaitingBars>
        <span className={cn(USAGE_WAITING_BAR, 'h-[5px] w-[52px] rounded-full')} />
        <span className={cn(USAGE_WAITING_BAR, 'h-2.5 w-6')} />
      </UsageWaitingBars>
    </div>
  )
}
