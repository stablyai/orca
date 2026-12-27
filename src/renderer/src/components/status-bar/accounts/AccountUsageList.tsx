import React, { useContext, useEffect, useRef } from 'react'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getBlockedUsageWindows } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import {
  getUsageWindowSections,
  hasUsageData
} from '#shared/agent-usage/display/usage-provider-windows'
import { usageAfterReset } from '#shared/agent-usage/display/usage-after-reset'
import { usageResetTimes } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { InlineUsageSkeleton } from '../usage/InlineProviderUsage'
import { ProviderPanel } from '../usage/provider-usage-panel'
import {
  UsageListContext,
  UsageListExpiryContext,
  UsageListFableContext,
  UsageListTimeContext
} from '../usage/UsageLimitLines'
import { UsageProviderRefreshContext } from '../usage/UsageRefreshButton'
import { useResetCountdownClock, useResetExpiryClock } from '../usage/useResetCountdownClock'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'

// Check, name, then "5h", bar and time. Under 440px the longest translated times do not fit: limits go below the name.
const LIST_COLUMNS =
  'grid-cols-[26px_minmax(80px,1fr)_fit-content(110px)_48px_minmax(52px,max-content)] @max-[440px]:grid-cols-[26px_fit-content(110px)_minmax(12px,1fr)_minmax(48px,max-content)]'

// The same with another bar and time for Fable.
const FABLE_LIST_COLUMNS =
  'grid-cols-[26px_minmax(80px,1fr)_fit-content(110px)_48px_minmax(42px,max-content)_54px_minmax(52px,max-content)] @max-[440px]:grid-cols-[26px_fit-content(110px)_minmax(12px,1fr)_minmax(38px,max-content)_minmax(12px,1fr)_minmax(48px,max-content)]'

// In the menu's own padding, so times stay in line with Used/Left and overflow stays visible.
const LIST_SCROLLBAR_CLASS =
  '-mr-1.5 [scrollbar-gutter:stable] [&::-webkit-scrollbar]:w-1.5! [&::-webkit-scrollbar-thumb]:[border-width:0_0_0_2px]!'

// A blocked limit counts down to its blocker's reset instead of its own.
function shownResets(p: ProviderRateLimits): (number | null | undefined)[] {
  const blocked = getBlockedUsageWindows(p)
  return getUsageWindowSections(p).map(
    ({ window }) => window && (blocked.get(window)?.resetsAt ?? window.resetsAt)
  )
}

/** Names the two columns once for all accounts; the limits themselves say it to screen readers. */
function UsageModelHeader(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      aria-hidden
      // Hidden while no account's row has limits: a reading without an account has no columns.
      className="sticky top-0 z-[2] hidden grid-cols-subgrid bg-popover pt-0.5 pr-2.5 pb-1 text-2xs text-muted-foreground group-has-[[role=menuitem]_[data-usage-limits]]/usage-list:grid"
    >
      <span className="col-[-5/-3] truncate">{t('statusBar.usage.allModels', 'All models')}</span>
      <span className="col-[-3/-1] truncate pl-1.5 @max-[440px]:pl-0">
        {t('auto.components.status.bar.tooltip.a79c64f87e', 'Fable')}
      </span>
    </div>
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
  const countdownNow = useResetCountdownClock(
    readings
      .flatMap((p) => (p ? shownResets(usageAfterReset(p, resetNow)) : []))
      // Why: dozens of countdowns share ticks on a 10 s grid instead of redrawing the list for each one.
      .map((resetsAt) => resetsAt && Math.ceil(resetsAt / 10_000) * 10_000)
  )
  const hasFable = readings.some((p) => p?.fableWeekly)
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
      <UsageListFableContext value={hasFable}>
        <UsageListExpiryContext value={resetNow}>
          <UsageListTimeContext value={Math.max(countdownNow, resetNow)}>
            <div
              ref={listRef}
              className={cn(
                '@container relative max-h-[min(380px,50vh)] min-h-0 scroll-py-[26px] overflow-y-auto scrollbar-sleek scrollbar-sleek-persistent',
                hasFable && 'has-[[role=menuitem]_[data-usage-limits]]:scroll-pt-12',
                LIST_SCROLLBAR_CLASS
              )}
            >
              <div
                className={cn(
                  'group/usage-list grid gap-x-2 gap-y-0.5 pb-1 *:col-span-full @max-[240px]:gap-x-1',
                  hasFable ? FABLE_LIST_COLUMNS : LIST_COLUMNS
                )}
              >
                {hasFable ? <UsageModelHeader /> : null}
                {children}
              </div>
            </div>
          </UsageListTimeContext>
        </UsageListExpiryContext>
      </UsageListFableContext>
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
      <div className="grid grid-cols-[minmax(0,1fr)_max-content] gap-x-2 *:col-span-full! [&_[data-usage-limits]_[data-usage-bar]]:w-2/3 **:data-usage-label:mr-auto **:data-usage-label:text-left">
        <UsageListFableContext value={null}>
          <LiveAccountUsage {...usage} />
        </UsageListFableContext>
      </div>
      {detail ? <span className="sr-only">{detail}</span> : null}
      {footer}
    </div>
  )
}
