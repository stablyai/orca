import React, { createContext, useContext } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { selectAntigravitySummaryBuckets } from '#shared/agent-usage/rate-limits/antigravity-usage-buckets'
import { getBlockedUsageWindows } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { usageResetTimes } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { usageAfterReset } from '#shared/agent-usage/display/usage-after-reset'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import {
  createPoolGroupLabelIndex,
  isGroupedUsagePool
} from '#shared/agent-usage/display/grouped-usage-pool'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import { InlineUsageSkeleton } from '../usage/InlineProviderUsage'
import { ProviderPanel } from '../usage/provider-usage-panel'
import { useResetCountdownClock, useResetExpiryClock } from '../usage/useResetCountdownClock'
import { UsageReadingTooltip } from '../usage/UsageReadingTooltip'
import { formatUsageReading, formatUsagePercentageLabel } from '../usage/usage-percentage-label'
import { formatLocalizedResetDuration } from '../usage/usage-reset-caption'
import { formatBlockedUsageReason } from '../usage/usage-blocked-reason'
import { isUsageDimmed, STRONG_USAGE_TRACK_CLASS } from '../usage/usage-health-tone'
import { FullSpentBarContext, UsageBar } from '../usage/usage-meter'
import { formatPoolRosterLabel } from '../usage/usage-pool-label'
import { getWindowSections } from '../usage/provider-usage-labels'
import {
  getProviderUsageErrorMessage,
  getProviderUsageStatusLabel,
  isUsageWaitingForCli
} from '#shared/agent-usage/status-copy/usage-error-copy'
import { ProviderExtraUsageSection } from '../usage/provider-extra-usage-section'
import { PrepaidBalanceDetails } from '../usage/PrepaidBalanceDetails'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'
import { AccountUsageUnavailable } from './AccountUsageGauge'

const AccountListTime = createContext(0)
const AccountExpiry = createContext(0)

export function hasAccountLimits(p?: ProviderRateLimits | null): boolean {
  return Boolean(p?.session || p?.weekly || p?.monthly || p?.fableWeekly || p?.buckets?.length)
}

function ResetTime({
  at,
  blockedReason
}: {
  at: number | null | undefined
  blockedReason?: (now: number) => string | null
}): React.JSX.Element {
  const now = useContext(AccountListTime)
  const locale = useIntlLocale()
  const reason = blockedReason?.(now)
  return (
    <>
      <span aria-hidden={Boolean(reason)} className="min-w-[6ch] text-right tabular-nums">
        {formatLocalizedResetDuration(at, now, locale)}
      </span>
      {reason ? <span className="sr-only">{reason}</span> : null}
    </>
  )
}

const AccountDisplay = createContext<UsagePercentageDisplay>('used')

/** Until the person scrolls, readings that arrive leave the keyboard's row in view, or else the account in use. */
function keepRowInView(list: HTMLDivElement | null): (() => void) | undefined {
  const rows = list?.firstElementChild
  if (!list || !rows) {
    return undefined
  }
  let placedAt = list.scrollTop
  const keep = (): void => {
    const row =
      list.querySelector<HTMLElement>('[role=menuitem]:focus-visible') ??
      list.querySelector<HTMLElement>('[data-current=true]')
    if (row) {
      const below = row.offsetTop + row.offsetHeight - list.clientHeight
      list.scrollTop = Math.min(row.offsetTop, Math.max(list.scrollTop, below))
    }
    placedAt = list.scrollTop
  }
  const resized = new ResizeObserver(keep)
  const onFocus = ({ target }: FocusEvent): void => {
    // A key scrolls to the row it focuses, but only after this event. The pointer focuses rows too.
    if (target instanceof Element && target.matches(':focus-visible')) {
      queueMicrotask(keep)
    }
  }
  const stop = (): void => {
    resized.disconnect()
    list.style.overflowAnchor = ''
    list.removeEventListener('focusin', onFocus)
    list.removeEventListener('scroll', onScroll)
  }
  // Any other scroll came from the person.
  const onScroll = (): void => {
    if (Math.abs(list.scrollTop - placedAt) > 1) {
      stop()
    }
  }
  // The browser's own correction for growing rows would look like the person's scroll.
  list.style.overflowAnchor = 'none'
  resized.observe(list)
  resized.observe(rows)
  list.addEventListener('focusin', onFocus)
  list.addEventListener('scroll', onScroll, { passive: true })
  return stop
}

export function AccountUsageList({
  readings,
  display,
  children
}: {
  readings: readonly (ProviderRateLimits | null | undefined)[]
  display: UsagePercentageDisplay
  children: React.ReactNode
}): React.JSX.Element {
  const resets = React.useMemo(
    () => readings.flatMap((p) => (p ? usageResetTimes(p) : [])),
    [readings]
  )
  const expiry = useResetExpiryClock(resets)
  // Align countdown updates across accounts without delaying actual expiry.
  const boundaries = React.useMemo(
    () => resets.map((at) => at && Math.ceil(at / 10_000) * 10_000),
    [resets]
  )
  const countdown = useResetCountdownClock(boundaries)
  const listTime = Math.max(expiry, countdown)
  return (
    <AccountDisplay value={display}>
      <AccountExpiry value={expiry}>
        <AccountListTime value={listTime}>
          <div
            ref={keepRowInView}
            className="@container/accounts relative max-h-[min(400px,50vh)] min-h-0 overflow-y-auto pb-1 scrollbar-sleek"
          >
            <div>{children}</div>
          </div>
        </AccountListTime>
      </AccountExpiry>
    </AccountDisplay>
  )
}

type LiveAccountUsageProps = {
  limits: ProviderRateLimits
  usageSignInHint?: string
  fetching?: boolean
}

export function LiveAccountUsage(props: LiveAccountUsageProps): React.JSX.Element {
  const now = useContext(AccountExpiry)
  const resets = React.useMemo(() => usageResetTimes(props.limits), [props.limits])
  // Recompute in both directions so a clock correction can restore a window.
  let resetThrough = -Infinity
  for (const at of resets) {
    if (at != null && at <= now && at > resetThrough) {
      resetThrough = at
    }
  }
  return <AccountReading {...props} resetThrough={resetThrough} />
}

/** One line for a failed read, so it never outgrows the account's own row. */
function AccountReadFailure({ limits }: { limits: ProviderRateLimits }): React.JSX.Element {
  const t = useTranslate()
  // Why: beside shown limits, a status such as "Usage unavailable" would contradict them.
  const label =
    hasUsageData(limits) && !isUsageWaitingForCli(limits)
      ? t('auto.components.status.bar.tooltip.e740f92596', 'Refresh failed')
      : getProviderUsageStatusLabel(limits, t)
  const message = getProviderUsageErrorMessage(limits, t)
  return (
    <AccountUsageUnavailable
      label={label}
      reason={message === label ? (limits.error ?? message) : message}
    />
  )
}

const AccountReading = React.memo(function AccountReading({
  limits: reading,
  usageSignInHint,
  fetching: fetchingOverride,
  resetThrough
}: LiveAccountUsageProps & { resetThrough: number }): React.JSX.Element {
  const t = useTranslate()
  const display = useContext(AccountDisplay)
  const fullWhenSpent = useContext(FullSpentBarContext)
  const fetching = fetchingOverride === undefined ? reading.status === 'fetching' : fetchingOverride
  const limits = usageAfterReset(reading, resetThrough)
  const sections = getWindowSections(
    limits.provider === 'antigravity' && limits.buckets
      ? { ...limits, buckets: [...selectAntigravitySummaryBuckets(limits.buckets)] }
      : limits,
    t
  )
  const { buckets } = reading
  const pools = React.useMemo(() => createPoolGroupLabelIndex(buckets ?? []), [buckets])
  if (fetching && !hasUsageData(limits)) {
    return <InlineUsageSkeleton />
  }
  if (limits.status === 'error' && !hasUsageData(limits) && !usageSignInHint) {
    return <AccountReadFailure limits={limits} />
  }
  if (
    !sections.some(({ window }) => window) ||
    usageSignInHint ||
    limits.status === 'unavailable'
  ) {
    return (
      <ProviderPanel
        p={limits}
        embedded
        showResetCredits={false}
        usageSignInHint={usageSignInHint}
        usagePercentageDisplay={display}
        className="text-right"
      />
    )
  }
  const blocked = getBlockedUsageWindows(limits)
  return (
    <div className={fetching ? 'animate-pulse motion-reduce:animate-none' : undefined}>
      <div className="grid grid-cols-[minmax(0,max-content)_minmax(24px,1fr)_auto] gap-x-1">
        {sections.map(({ window, label }) => {
          if (!window) {
            return null
          }
          const blocker = blocked.get(window)
          const reset = blocker ? blocker.resetsAt : window.resetsAt
          const dimmed = isUsageDimmed(window.usedPercent, Boolean(blocker), fullWhenSpent)
          const name = isGroupedUsagePool(window) ? formatPoolRosterLabel(window, pools, t) : label
          const reason = blocker
            ? (time: number) => formatBlockedUsageReason(limits, blocker, time, t, pools)
            : undefined
          return (
            <UsageReadingTooltip
              key={label}
              read={() =>
                formatUsageReading(
                  limits,
                  { label, window },
                  display,
                  t,
                  reason?.(Date.now()) ?? null
                )
              }
            >
              <div className="col-span-full grid min-h-5 grid-cols-subgrid items-center">
                <span className="min-w-12 truncate text-muted-foreground">{name}</span>
                <UsageBar
                  usedPercent={window.usedPercent}
                  display={display}
                  tone={dimmed ? 'plain' : 'health'}
                  trackClassName={STRONG_USAGE_TRACK_CLASS}
                  className={dimmed ? 'h-1 w-full opacity-50' : 'h-1 w-full'}
                />
                <span className="sr-only">
                  {formatUsagePercentageLabel(window.usedPercent, display, t)}
                </span>
                <ResetTime at={reset} blockedReason={reason} />
              </div>
            </UsageReadingTooltip>
          )
        })}
      </div>
      {limits.extraUsage ? (
        <ProviderExtraUsageSection
          balance={limits.extraUsage}
          provider={limits.provider}
          textClass="text-foreground"
          mutedClass="text-muted-foreground"
          faintClass="text-muted-foreground/80"
          emptyBarClass={STRONG_USAGE_TRACK_CLASS}
          usagePercentageDisplay={display}
        />
      ) : null}
      {limits.error ? <AccountReadFailure limits={limits} /> : null}
      {limits.prepaidBalance ? (
        <PrepaidBalanceDetails
          balance={limits.prepaidBalance}
          textClass="text-foreground"
          mutedClass="text-muted-foreground"
          faintClass="text-muted-foreground/80"
        />
      ) : null}
    </div>
  )
})

export function UnlistedAccountUsage({
  label,
  active = false,
  footer,
  ...usage
}: React.ComponentProps<typeof LiveAccountUsage> & {
  label?: string
  active?: boolean
  footer?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <AccountSwitchRowItem
      label={label || t('accounts.usage.otherAccount', 'Other account')}
      active={active}
      footer={footer}
      onSelect={(event) => event.preventDefault()}
    >
      <LiveAccountUsage {...usage} />
    </AccountSwitchRowItem>
  )
}
