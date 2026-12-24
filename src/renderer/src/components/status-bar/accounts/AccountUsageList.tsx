import React, { useContext, useMemo } from 'react'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getUsageWindowSections,
  hasUsageData
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { InlineUsageSkeleton } from '../usage/InlineProviderUsage'
import { ProviderPanel } from '../usage/provider-usage-panel'
import { UsageListContext } from '../usage/UsageLimitLines'
import { UsageProviderRefreshContext } from '../usage/UsageRefreshButton'
import { useResetCountdownClock } from '../usage/useResetCountdownClock'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'

/** One column set and one countdown clock for every account's limits. */
export function AccountUsageList({
  readings,
  children
}: {
  readings: readonly (ProviderRateLimits | null | undefined)[]
  children: React.ReactNode
}): React.JSX.Element {
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const now = useResetCountdownClock(
    readings
      .flatMap((p) => (p ? getUsageWindowSections(p) : []))
      // Why: dozens of countdowns share ticks on a 10 s grid instead of redrawing the list for each one.
      .map(({ window }) => window?.resetsAt && Math.ceil(window.resetsAt / 10_000) * 10_000)
  )
  const list = useMemo(() => ({ now, display }), [now, display])
  return (
    <UsageListContext value={list}>
      <div className="@container max-h-[720px] min-h-0 overflow-y-auto pb-1 scrollbar-sleek">
        {/* Too narrow for name and limits side by side: the limits move under the name. */}
        <div className="grid grid-cols-[26px_minmax(112px,1fr)_max-content_minmax(24px,72px)_max-content] gap-x-2 *:col-span-full @max-[320px]:grid-cols-[26px_max-content_minmax(24px,1fr)_max-content] @max-[210px]:grid-cols-[10px_max-content_minmax(12px,1fr)_max-content] @max-[210px]:gap-x-1">
          {children}
        </div>
      </div>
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
  const display = useContext(UsageListContext)?.display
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
      <div className="grid grid-cols-[max-content_minmax(12px,1fr)_max-content] gap-x-2 *:col-span-full! **:data-usage-label:text-left @max-[210px]:gap-x-1">
        <LiveAccountUsage {...usage} />
      </div>
      {footer}
    </div>
  )
}
