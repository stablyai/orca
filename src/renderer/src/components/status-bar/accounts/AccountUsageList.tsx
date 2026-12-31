import React, { createContext, useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { selectAntigravitySummaryBuckets } from '#shared/agent-usage/rate-limits/antigravity-usage-buckets'
import { getBlockedUsageWindows } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { usageResetTimes } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { usageAfterReset } from '#shared/agent-usage/display/usage-after-reset'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import { InlineUsageSkeleton } from '../usage/InlineProviderUsage'
import { ProviderPanel } from '../usage/provider-usage-panel'
import { useResetCountdownClock, useResetExpiryClock } from '../usage/useResetCountdownClock'
import { UsageLimitLines } from '../usage/UsageLimitLines'
import { STRONG_USAGE_TRACK_CLASS } from '../usage/usage-health-tone'
import { getWindowSections } from '../usage/provider-usage-labels'
import { ProviderUsageErrorMessage } from '../usage/provider-usage-error-message'
import { getProviderUsageErrorMessage } from '#shared/agent-usage/status-copy/usage-error-copy'
import { ProviderExtraUsageSection } from '../usage/provider-extra-usage-section'
import { PrepaidBalanceDetails } from '../usage/PrepaidBalanceDetails'
import { AccountSwitchRowItem } from './AccountSwitchRowItem'

const AccountListTime = createContext(0)
const AccountExpiry = createContext(0)

export function hasAccountLimits(p?: ProviderRateLimits | null): boolean {
  return Boolean(p?.session || p?.weekly || p?.monthly || p?.fableWeekly || p?.buckets?.length)
}

/** Reads the countdown clock here so a tick redraws only the lines. */
function AccountLimitLines(
  props: Omit<React.ComponentProps<typeof UsageLimitLines>, 'now' | 'account'>
): React.JSX.Element {
  return <UsageLimitLines {...props} account now={useContext(AccountListTime)} />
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

const AccountReading = React.memo(function AccountReading({
  limits: reading,
  usageSignInHint,
  fetching: fetchingOverride,
  resetThrough
}: LiveAccountUsageProps & { resetThrough: number }): React.JSX.Element {
  const t = useTranslate()
  const display = useContext(AccountDisplay)
  const fetching = fetchingOverride === undefined ? reading.status === 'fetching' : fetchingOverride
  const limits = usageAfterReset(reading, resetThrough)
  const sections = getWindowSections(
    limits.provider === 'antigravity' && limits.buckets
      ? { ...limits, buckets: [...selectAntigravitySummaryBuckets(limits.buckets)] }
      : limits,
    t
  )
  if (fetching && !hasUsageData(limits)) {
    return <InlineUsageSkeleton />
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
  return (
    <div className={fetching ? 'animate-pulse motion-reduce:animate-none' : undefined}>
      <AccountLimitLines
        limits={limits}
        sections={sections}
        blocked={getBlockedUsageWindows(limits)}
        display={display}
      />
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
      {limits.error ? (
        <ProviderUsageErrorMessage
          label={undefined}
          message={getProviderUsageErrorMessage(limits, t)}
          stale
          inverted={false}
        />
      ) : null}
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
