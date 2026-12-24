import React, { useContext, useEffect, useRef } from 'react'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getBlockedUsageWindows } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import {
  getUsageWindowSections,
  hasUsageData
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { usageAfterReset } from '../../../../../shared/agent-usage/display/usage-after-reset'
import { usageResetTimes } from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import { InlineUsageSkeleton } from '../usage/InlineProviderUsage'
import { ProviderPanel } from '../usage/provider-usage-panel'
import {
  UsageListContext,
  UsageListExpiryContext,
  UsageListTimeContext
} from '../usage/UsageLimitLines'
import { UsageProviderRefreshContext } from '../usage/UsageRefreshButton'
import { useResetCountdownClock, useResetExpiryClock } from '../usage/useResetCountdownClock'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'

// A blocked limit counts down to its blocker's reset instead of its own.
function shownResets(p: ProviderRateLimits): (number | null | undefined)[] {
  const blocked = getBlockedUsageWindows(p)
  return getUsageWindowSections(p).map(
    ({ window }) => window && (blocked.get(window)?.resetsAt ?? window.resetsAt)
  )
}

/** One pair of clocks for every limit in a list: exact resets, and countdowns on a shared 10 s grid. */
export function useUsageListClocks(readings: readonly (ProviderRateLimits | null | undefined)[]): {
  resetNow: number
  countdownNow: number
} {
  // Exact, apart from the countdowns: a limit drops to 0% the moment it resets.
  const resetNow = useResetExpiryClock(readings.flatMap((p) => (p ? usageResetTimes(p) : [])))
  const countdownNow = useResetCountdownClock(
    readings
      .flatMap((p) => (p ? shownResets(usageAfterReset(p, resetNow)) : []))
      // Why: dozens of countdowns share ticks on a 10 s grid instead of redrawing the list for each one.
      .map((resetsAt) => resetsAt && Math.ceil(resetsAt / 10_000) * 10_000)
  )
  return { resetNow, countdownNow: Math.max(countdownNow, resetNow) }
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
  const { resetNow, countdownNow } = useUsageListClocks(readings)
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
      <UsageListExpiryContext value={resetNow}>
        <UsageListTimeContext value={countdownNow}>
          <div
            ref={listRef}
            className="@container relative max-h-[min(400px,50vh)] min-h-0 overflow-y-auto pb-1 scrollbar-sleek"
          >
            {/* Too narrow for name and limits side by side: the limits move under the name. */}
            <div className="grid grid-cols-[26px_minmax(80px,1fr)_minmax(0,max-content)_max-content] gap-x-2 *:col-span-full @max-[320px]:grid-cols-[26px_minmax(0,1fr)_max-content] @max-[240px]:grid-cols-[10px_minmax(0,1fr)_max-content] @max-[240px]:gap-x-1">
              {children}
            </div>
          </div>
        </UsageListTimeContext>
      </UsageListExpiryContext>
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
  footer,
  ...usage
}: React.ComponentProps<typeof LiveAccountUsage> & {
  /** Empty while the owner is unknown; the reading then takes the full width. */
  label?: string
  active?: boolean
  footer?: React.ReactNode
}): React.JSX.Element {
  if (label) {
    return (
      <AccountSwitchRowItem
        label={label}
        active={active}
        footer={footer}
        onSelect={(event) => event.preventDefault()}
      >
        <LiveAccountUsage {...usage} />
      </AccountSwitchRowItem>
    )
  }
  return (
    <div className="space-y-2 px-2.5 py-1 text-xs">
      <div className="grid grid-cols-[minmax(0,1fr)_max-content] gap-x-2 *:col-span-full! [&_[data-usage-limits]_[data-usage-bar]]:w-2/3 **:data-usage-label:mr-auto **:data-usage-label:text-left">
        <LiveAccountUsage {...usage} />
      </div>
      {footer}
    </div>
  )
}
