import React, { createContext, useContext } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { usageResetTimes } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { usageAfterReset } from '#shared/agent-usage/display/usage-after-reset'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { hasUsageData } from '#shared/agent-usage/display/usage-provider-windows'
import { InlineUsageSkeleton } from '../usage/InlineProviderUsage'
import { ProviderPanel } from '../usage/provider-usage-panel'
import { useResetCountdownClock, useResetExpiryClock } from '../usage/useResetCountdownClock'
import { UsageReadingTooltip } from '../usage/UsageReadingTooltip'
import { formatUsageReading } from '../usage/usage-percentage-label'
import { formatLocalizedResetDuration } from '../usage/usage-reset-caption'
import { formatBlockedUsageReason } from '../usage/usage-blocked-reason'
import { STRONG_USAGE_TRACK_CLASS } from '../usage/usage-health-tone'
import { FullSpentBarContext, UsageBar } from '../usage/usage-meter'
import { ProviderUsageErrorMessage } from '../usage/provider-usage-error-message'
import { getProviderUsageErrorMessage } from '#shared/agent-usage/status-copy/usage-error-copy'
import { ProviderExtraUsageSection } from '../usage/provider-extra-usage-section'
import { PrepaidBalanceDetails } from '../usage/PrepaidBalanceDetails'
import { AccountSwitchRowItem, AccountUsageRowLayoutContext } from './AccountSwitchRowItem'
import { buildAccountUsageDisplay } from './account-usage-list-presentation'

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
  const duration = formatLocalizedResetDuration(at, now, locale)
  return (
    <span
      className={cn(
        'whitespace-nowrap text-right tabular-nums text-muted-foreground',
        duration && 'min-w-[6ch]'
      )}
    >
      <span aria-hidden={Boolean(reason)}>{duration}</span>
      {reason ? <span className="sr-only">{reason}</span> : null}
    </span>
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
  hideInlineAccountLabel = false,
  children
}: {
  readings: readonly (ProviderRateLimits | null | undefined)[]
  display: UsagePercentageDisplay
  hideInlineAccountLabel?: boolean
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
      <AccountUsageRowLayoutContext
        value={hideInlineAccountLabel ? 'single-account' : 'multi-account'}
      >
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
      </AccountUsageRowLayoutContext>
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
  const singleAccount = useContext(AccountUsageRowLayoutContext) === 'single-account'
  const fullWhenSpent = useContext(FullSpentBarContext)
  const fetching = fetchingOverride === undefined ? reading.status === 'fetching' : fetchingOverride
  const limits = usageAfterReset(reading, resetThrough)
  const { rows, pools } = buildAccountUsageDisplay({
    limits,
    display,
    fullWhenSpent,
    t,
    sourceBuckets: reading.buckets
  })
  if (fetching && !hasUsageData(limits)) {
    return <InlineUsageSkeleton />
  }
  if (rows.length === 0 || usageSignInHint || limits.status === 'unavailable') {
    return (
      <ProviderPanel
        p={limits}
        embedded
        showResetCredits={false}
        usageSignInHint={usageSignInHint}
        usagePercentageDisplay={display}
        className={singleAccount ? 'w-full' : 'text-right'}
      />
    )
  }
  return (
    <div className={fetching ? 'animate-pulse motion-reduce:animate-none' : undefined}>
      <div
        className={
          singleAccount
            ? 'grid grid-cols-[minmax(0,max-content)_minmax(48px,1fr)_auto_max-content] gap-x-2'
            : 'grid grid-cols-[minmax(0,max-content)_minmax(24px,1fr)_auto_max-content] gap-x-1'
        }
      >
        {rows.map((row) => {
          const reason = row.blocker
            ? (time: number) => formatBlockedUsageReason(limits, row.blocker, time, t, pools)
            : undefined
          return (
            <UsageReadingTooltip
              key={row.key}
              read={() =>
                formatUsageReading(
                  limits,
                  { label: row.label, window: row.window },
                  display,
                  t,
                  reason?.(Date.now()) ?? null
                )
              }
            >
              <div className="col-span-full grid min-h-5 grid-cols-subgrid items-center">
                <span className="min-w-12 truncate text-muted-foreground">{row.name}</span>
                <UsageBar
                  usedPercent={row.usedPercent}
                  display={display}
                  tone={row.dimmed ? 'plain' : 'health'}
                  trackClassName={STRONG_USAGE_TRACK_CLASS}
                  className={row.dimmed ? 'h-1 w-full opacity-50' : 'h-1 w-full'}
                />
                <ResetTime at={row.resetAt} blockedReason={reason} />
                <span className="min-w-8 shrink-0 whitespace-nowrap text-right font-medium tabular-nums text-foreground">
                  <span aria-hidden="true">{row.percentageText}</span>
                  <span className="sr-only">{row.percentageLabel}</span>
                </span>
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
