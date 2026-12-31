import { Loader2 } from 'lucide-react'
import React, { useContext } from 'react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isSpendWithoutLimit } from '#shared/agent-usage/display/usage-provider-windows'
import { getBlockedUsageWindows } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { normalizeUsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { useResetCountdownClock } from '@/components/status-bar/usage/useResetCountdownClock'
import { formatCompactExtraUsage } from './format-compact-extra-usage'
import { isUsageDimmed, STRONG_USAGE_TRACK_CLASS } from './usage-health-tone'
import { FullSpentBarContext, UsageBar } from './usage-meter'
import { UsageReadingTooltip } from './UsageReadingTooltip'
import { formatWindowLabel } from '#shared/agent-usage/rate-limits/rate-limit-window-label'
import {
  formatBareUsagePercentage,
  formatUsagePercentageLabel,
  formatUsageReading,
  fullUsageSection
} from './usage-percentage-label'
import { getUsageRosterRowState } from './usage-roster-row-state'
import { formatLocalizedResetDuration, formatResetsInCaption } from './usage-reset-caption'
import { formatBlockedUsageReason } from './usage-blocked-reason'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

type InlineUsageWindow = {
  key: string
  used: number
  label: string
  resetsAt: number | null
  source: RateLimitWindow
}

export function InlineUsageBars({
  limits,
  isFetching
}: {
  limits: ProviderRateLimits
  isFetching: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const fullWhenSpent = useContext(FullSpentBarContext)
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  // Why: tick every displayed reset countdown live via one boundary-scheduled clock (#5399).
  const now = useResetCountdownClock([
    limits.session?.resetsAt,
    limits.weekly?.resetsAt,
    limits.fableWeekly?.resetsAt,
    // Monthly also when hidden: a spent month names its reset in blocked rows' hover text.
    limits.monthly?.resetsAt
  ])
  const usageWindows = [
    limits.session
      ? {
          key: 'session',
          used: limits.session.usedPercent,
          label: formatWindowLabel(limits.session.windowMinutes),
          resetsAt: limits.session.resetsAt,
          source: limits.session
        }
      : null,
    limits.weekly
      ? {
          key: 'weekly',
          used: limits.weekly.usedPercent,
          label: t('auto.components.status.bar.StatusBar.5c938d39ac', 'wk'),
          resetsAt: limits.weekly.resetsAt,
          source: limits.weekly
        }
      : null,
    limits.fableWeekly
      ? {
          key: 'fableWeekly',
          used: limits.fableWeekly.usedPercent,
          label: t('auto.components.status.bar.StatusBar.54e8d6bb2d', 'Fable'),
          resetsAt: limits.fableWeekly.resetsAt,
          source: limits.fableWeekly
        }
      : null,
    // Why: matches the status bar chip; monthly is the only limit when there is no 5h/7d window.
    limits.monthly && !limits.session && !limits.weekly
      ? {
          key: 'monthly',
          used: limits.monthly.usedPercent,
          label: formatWindowLabel(limits.monthly.windowMinutes),
          resetsAt: limits.monthly.resetsAt,
          source: limits.monthly
        }
      : null
  ].filter((window): window is InlineUsageWindow => window !== null)
  const blocked = getBlockedUsageWindows(limits)
  const showSpend = isSpendWithoutLimit(limits.extraUsage)
  // Why: a lapsed token or failed refresh is not a sign-out; ask for a sign-in only when one is confirmed.
  const emptyState =
    usageWindows.length === 0 && !showSpend && limits.status === 'error'
      ? getUsageRosterRowState(limits, false, t)
      : null

  return (
    <div
      className={`grid min-h-7 w-full grid-cols-[2rem_minmax(0,1fr)_minmax(2rem,auto)_minmax(2.75rem,auto)] content-center items-center gap-x-1 gap-y-1.5 ${isFetching ? 'animate-pulse motion-reduce:animate-none' : ''}`}
    >
      {showSpend ? (
        <span className="col-span-full text-3xs tabular-nums text-muted-foreground">
          {formatCompactExtraUsage(limits.extraUsage, t)}
        </span>
      ) : null}
      {usageWindows.map((window) => {
        const resetCaption = formatResetsInCaption(window.resetsAt, now, intlLocale, t)
        const blocker = blocked.get(window.source)
        const blockedReason = formatBlockedUsageReason(limits, blocker, now, t)
        const dimmed = isUsageDimmed(window.used, blocker !== undefined, fullWhenSpent)
        const read = (): string =>
          formatUsageReading(
            limits,
            fullUsageSection(limits, window.source, t),
            display,
            t,
            blockedReason
          )
        const line = (
          <div
            role="img"
            className={`col-span-full grid min-w-0 grid-cols-subgrid items-center text-3xs text-muted-foreground ${dimmed ? 'opacity-50' : ''}`}
            aria-label={`${window.label}: ${formatUsagePercentageLabel(window.used, display, t)}${resetCaption ? `, ${resetCaption}` : ''}${blockedReason ? `, ${blockedReason}` : ''}`}
          >
            <span className="truncate">{window.label}</span>
            <UsageBar
              usedPercent={window.used}
              display={display}
              tone={dimmed ? 'plain' : 'health'}
              paceWindow={window.source}
              now={now}
              className="h-1 w-full [&_span]:transition-none"
              trackClassName={STRONG_USAGE_TRACK_CLASS}
            />
            <span className="text-right tabular-nums">
              {formatBareUsagePercentage(window.used, display, t)}
            </span>
            <span className="text-right break-keep tabular-nums">
              {formatLocalizedResetDuration(window.resetsAt, now, intlLocale)}
            </span>
          </div>
        )
        return (
          <UsageReadingTooltip key={window.key} account read={read} title={blockedReason}>
            {line}
          </UsageReadingTooltip>
        )
      })}
      {emptyState ? (
        <span className="col-span-full text-3xs text-muted-foreground">
          {emptyState.kind === 'sign-in'
            ? t('auto.components.status.bar.StatusBar.f19a63e7cd', 'Sign in to see usage')
            : emptyState.statusLabel}
        </span>
      ) : null}
    </div>
  )
}

export function isUnavailableInactiveUsage(limits: ProviderRateLimits | null | undefined): boolean {
  return (
    limits?.status === 'error' &&
    !limits.session &&
    !limits.weekly &&
    !limits.fableWeekly &&
    !limits.monthly
  )
}

export function InlineUsageSignInAction({
  isSigningIn,
  disabled,
  accountLabel,
  onSignIn,
  showBusyLabel = false,
  filled = false
}: {
  isSigningIn: boolean
  disabled: boolean
  accountLabel: string
  onSignIn: () => void
  /** Say "Signing in…" while busy instead of keeping the "Sign in" label beside the spinner. */
  showBusyLabel?: boolean
  /** A soft filled button instead of the accent link, for the account card. */
  filled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuItem
      asChild
      disabled={disabled}
      onSelect={(event) => {
        event.preventDefault()
        onSignIn()
      }}
      variant="account-row-action"
    >
      <Button
        type="button"
        variant={filled ? 'soft-fill' : 'theme-accent-link'}
        size="xs"
        disabled={disabled}
        aria-label={`${t('auto.components.status.bar.StatusBar.c35af53b73', 'Sign in')}: ${accountLabel}`}
      >
        {isSigningIn ? (
          <Loader2 className="size-3 animate-spin motion-reduce:animate-none" />
        ) : null}
        {isSigningIn && showBusyLabel
          ? t('auto.components.OrcaSignInProgress.signingIn', 'Signing in…')
          : t('auto.components.status.bar.StatusBar.c35af53b73', 'Sign in')}
      </Button>
    </DropdownMenuItem>
  )
}

export function InlineUsageSkeleton(): React.JSX.Element {
  return (
    <div
      aria-hidden="true"
      className="grid min-h-7 w-full animate-pulse motion-reduce:animate-none grid-cols-[2rem_minmax(0,1fr)_minmax(2rem,auto)_minmax(2.75rem,auto)] content-center items-center gap-x-1 gap-y-1.5"
    >
      <div className="col-span-full grid grid-cols-subgrid items-center">
        <div className="h-2 w-5 rounded bg-muted" />
        <div className="h-1 rounded-full bg-muted" />
        <div className="ml-auto h-2 w-6 rounded bg-muted" />
        <div className="ml-auto h-2 w-7 rounded bg-muted" />
      </div>
      <div className="col-span-full grid grid-cols-subgrid items-center">
        <div className="h-2 w-4 rounded bg-muted" />
        <div className="h-1 rounded-full bg-muted" />
        <div className="ml-auto h-2 w-6 rounded bg-muted" />
        <div className="ml-auto h-2 w-8 rounded bg-muted" />
      </div>
    </div>
  )
}
