import React, { useContext, useEffect, useRef } from 'react'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getBlockedUsageWindows } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import {
  getUsageWindowSections,
  hasUsageData
} from '#shared/agent-usage/display/usage-provider-windows'
import { isGroupedUsagePool } from '#shared/agent-usage/display/grouped-usage-pool'
import { usageAfterReset } from '#shared/agent-usage/display/usage-after-reset'
import { usageResetTimes } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { cn } from '@/lib/class-names'
import { InlineUsageSkeleton } from '../usage/InlineProviderUsage'
import { ProviderPanel } from '../usage/provider-usage-panel'
import {
  UsageListContext,
  UsageListGroupedContext,
  UsageListExpiryContext,
  UsageListTimeContext
} from '../usage/UsageLimitLines'
import { UsageProviderRefreshContext } from '../usage/UsageRefreshButton'
import { validResetAt } from '../usage/usage-reset-caption'
import { useResetCountdownClock, useResetExpiryClock } from '../usage/useResetCountdownClock'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'

// Name, then limits as "5h ▬▬ 1h 12m". Too narrow for both side by side: the limits move under the name.
const LIST_COLUMNS = 'grid-cols-[26px_minmax(80px,1fr)_minmax(0,max-content)_max-content]'

// The same with a column for the model name in front of each limit.
const GROUPED_LIST_COLUMNS =
  'grid-cols-[26px_minmax(80px,1fr)_fit-content(110px)_max-content_max-content_max-content] @max-[320px]:grid-cols-[26px_fit-content(110px)_1fr_max-content_max-content] @max-[215px]:grid-cols-[26px_fit-content(110px)_1fr_max-content]'

const FULL_COLUMNS = 'grid-cols-[minmax(0,1fr)_max-content]'
const GROUPED_FULL_COLUMNS = 'grid-cols-[minmax(0,max-content)_max-content_1fr_max-content]'

// A blocked limit counts down to its blocker's reset instead of its own.
function shownResets(p: ProviderRateLimits): (number | null | undefined)[] {
  const blocked = getBlockedUsageWindows(p)
  return getUsageWindowSections(p).map(
    ({ window }) => window && (blocked.get(window)?.resetsAt ?? window.resetsAt)
  )
}

/** One column set and one pair of clocks for every account's limits. */
export function AccountUsageList({
  readings,
  listed = true,
  display,
  children
}: {
  /** What the rows show, one entry per reading. */
  readings: readonly (ProviderRateLimits | null | undefined)[]
  /** False until the host lists its accounts. */
  listed?: boolean
  display: UsagePercentageDisplay
  children: React.ReactNode
}): React.JSX.Element {
  // Exact, apart from the countdowns: a limit drops to 0% the moment it resets.
  const resetNow = useResetExpiryClock(readings.flatMap((p) => (p ? usageResetTimes(p) : [])))
  const resets = readings.flatMap((p) => (p ? shownResets(usageAfterReset(p, resetNow)) : []))
  const countdownNow = useResetCountdownClock(
    resets
      // Why: dozens of countdowns share ticks on a 10 s grid instead of redrawing the list for each one.
      .map((resetsAt) => resetsAt && Math.ceil(resetsAt / 10_000) * 10_000)
  )
  const now = Math.max(countdownNow, resetNow)
  const hasTime = resets.some((resetsAt) => (validResetAt(resetsAt) ?? 0) > now)
  const grouped = readings.some((p) => p?.buckets?.some(isGroupedUsagePool))
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Why a frame: the menu gets its height, and the keyboard its first row, right after this mounts.
    const frame = requestAnimationFrame(() => {
      const list = listRef.current
      const row = list?.querySelector<HTMLElement>('[data-current=true]')
      if (list && row) {
        const below = row.offsetTop + row.offsetHeight - list.clientHeight
        list.scrollTop = Math.min(row.offsetTop, below)
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [listed])
  return (
    <UsageListContext value={display}>
      <UsageListGroupedContext value={grouped}>
        <UsageListExpiryContext value={resetNow}>
          <UsageListTimeContext value={now}>
            <div
              ref={listRef}
              className="@container relative max-h-[min(380px,50vh)] min-h-0 scroll-py-[26px] overflow-y-auto scrollbar-sleek"
            >
              <div
                className={cn(
                  'grid gap-x-2 pb-1 *:col-span-full @max-[240px]:gap-x-1',
                  // Dashes alone would leave the bars at the list's edge.
                  !hasTime && '**:data-usage-time:min-w-[41px]',
                  grouped ? GROUPED_LIST_COLUMNS : LIST_COLUMNS
                )}
              >
                {children}
              </div>
            </div>
          </UsageListTimeContext>
        </UsageListExpiryContext>
      </UsageListGroupedContext>
    </UsageListContext>
  )
}

/** The provider's live reading inside the row of the account it belongs to: limits, spend, credits, errors. */
export function LiveAccountUsage({
  limits,
  usageSignInHint,
  showResetCredits = false
}: {
  limits: ProviderRateLimits
  usageSignInHint?: string
  showResetCredits?: boolean
}): React.JSX.Element {
  const display = useContext(UsageListContext) ?? undefined
  const refresh = useContext(UsageProviderRefreshContext)
  if (limits.status === 'fetching' && !hasUsageData(limits)) {
    return (
      <div className="w-32">
        <InlineUsageSkeleton />
      </div>
    )
  }
  return (
    <ProviderPanel
      p={limits}
      embedded
      showResetCredits={showResetCredits}
      usageSignInHint={usageSignInHint}
      usagePercentageDisplay={display}
      className={
        refresh?.isProviderRefreshing(limits.provider)
          ? 'animate-pulse motion-reduce:animate-none'
          : undefined
      }
    />
  )
}

/** The live reading when no saved account's row can hold it, or the agent has no account switching. */
export function UnlistedAccountUsage({
  label,
  active = false,
  detail,
  footer,
  ...usage
}: React.ComponentProps<typeof LiveAccountUsage> & {
  /** Empty while the owner is unknown; the reading then takes the full width. */
  label?: string
  active?: boolean
  detail?: string | null
  footer?: React.ReactNode
}): React.JSX.Element {
  const grouped = useContext(UsageListGroupedContext)
  if (label) {
    return (
      <AccountSwitchRowItem
        label={label}
        detail={detail}
        active={active}
        footer={footer}
        onSelect={(event) => event.preventDefault()}
      >
        <LiveAccountUsage {...usage} />
      </AccountSwitchRowItem>
    )
  }
  return (
    <div className="space-y-2 px-2.5 py-1 text-xs" title={detail ?? undefined}>
      <div
        className={cn(
          'grid gap-x-2 *:col-span-full! [&_[data-usage-limits]_[data-usage-bar]]:w-2/3 **:data-usage-label:mr-auto **:data-usage-label:text-left',
          grouped ? GROUPED_FULL_COLUMNS : FULL_COLUMNS
        )}
      >
        <LiveAccountUsage {...usage} />
      </div>
      {detail ? <span className="sr-only">{detail}</span> : null}
      {footer}
    </div>
  )
}
