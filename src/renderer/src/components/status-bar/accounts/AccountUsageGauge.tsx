import React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  getUsageHealthTone,
  normalizeUsagePercentageDisplay
} from '#shared/agent-usage/display/usage-percentage-display'
import { normalizeStatusBarUsageMode } from '#shared/status-bar/status-bar-usage-mode'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { isGroupedUsagePool } from '#shared/agent-usage/display/grouped-usage-pool'
import {
  getProviderDisplayName,
  isSpendWithoutLimit
} from '#shared/agent-usage/display/usage-provider-windows'
import {
  formatHeadlineWindowLabel,
  getAccountUsageWindow,
  getTopScopedSection,
  getUrgentScopedSection,
  usedSections
} from '../usage/usage-headline-sections'
import { formatResetsInCaption, validResetAt } from '../usage/usage-reset-caption'
import { useResetCountdownClock, useUsageAfterReset } from '../usage/useResetCountdownClock'
import { getUsageRosterRowState } from '../usage/usage-roster-row-state'
import { isClaudeUsageWaitingForClaude } from '#shared/agent-usage/status-copy/usage-error-copy'
import {
  formatBareUsagePercentage,
  formatUsagePercentageLabel,
  formatUsageRowReading,
  fullUsageSection
} from '../usage/usage-percentage-label'
import { UsageReadingTooltip, useUsageReadingSurface } from '../usage/UsageReadingTooltip'
import { STRONG_USAGE_TRACK_CLASS } from '../usage/usage-health-tone'
import { UsageBar, UsageValue } from '../usage/usage-meter'
import { formatSummaryPoolGroupLabel } from '../usage/usage-pool-label'
import { InlineUsageBars } from '../usage/InlineProviderUsage'
import { claudeInactiveUsageId } from '#shared/agent-accounts/claude/claude-system-default-usage'
import { accountDistroKey as claudeAccountDistroKey } from '#shared/agent-accounts/runtime-selection'
import type { ClaudeStatusSwitchTarget } from './status-bar-runtime-targets'

/** Muted state for an account whose usage read is in flight. */
export function AccountUsageReading(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      data-usage-reading
      className="flex min-h-7 items-center justify-end text-[11px] text-muted-foreground"
    >
      {t('accounts.usageRead.reading', 'Reading usage…')}
    </span>
  )
}

/** Muted state for an account whose read ended without a reading; the reason is a tooltip. */
export function AccountUsageUnavailable({ reason }: { reason?: string }): React.JSX.Element {
  const t = useTranslate()
  const why = reason ?? t('accounts.usageRead.failed', "Orca couldn't read this account's usage")
  const line = (
    <span
      data-usage-unavailable
      className="flex min-h-7 items-center justify-end text-[11px] text-muted-foreground"
    >
      {t('auto.components.status.bar.tooltip.f8b8dbed85', 'Usage unavailable')}
    </span>
  )
  return (
    <UsageReadingTooltip account read={() => why} title={why}>
      {line}
    </UsageReadingTooltip>
  )
}

/** Muted placeholder for a reading that says nothing about ordinary requests (Fable only). */
export function AccountUsageNotChecked({
  provider = 'claude'
}: {
  provider?: ProviderRateLimits['provider']
}): React.JSX.Element {
  const t = useTranslate()
  const description = t(
    'accounts.usageRead.updatesOnRun',
    'Updates the next time {{agent}} runs.',
    {
      agent: getProviderDisplayName(provider)
    }
  )
  const line = (
    <span
      data-usage-not-checked
      className="flex min-h-7 items-center justify-end text-[11px] text-muted-foreground"
    >
      {t('auto.components.status.bar.UsageRosterPanel.notChecked', 'No reading yet')}
    </span>
  )
  return (
    <UsageReadingTooltip account read={() => description} title={description}>
      {line}
    </UsageReadingTooltip>
  )
}

/** True when a Claude account row has no reading yet and will get one the next time Claude runs. */
export function isClaudeAccountNotChecked(limits: ProviderRateLimits | null | undefined): boolean {
  if (!limits) {
    return true
  }
  return usedSections(limits).length === 0 && isClaudeUsageWaitingForClaude(limits)
}

/** One mini bar and value per account, or all windows in Detailed switcher rows. */
export function AccountUsageGauge({
  limits: reading,
  isFetching,
  detailed = false
}: {
  limits: ProviderRateLimits
  isFetching: boolean
  /** Fixed-width switcher rows delegate to multi-window bars in Detailed mode; content-sized cards stay compact. */
  detailed?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const inSurface = useUsageReadingSurface()
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const usageMode = normalizeStatusBarUsageMode(useAppStoreKey('statusBarUsageMode'))
  const { limits } = useUsageAfterReset(reading)
  // Keep Fable-only accounts on the unchecked fallback; Detailed rows expand only when primary windows exist.
  const hasPrimaryInlineWindows = Boolean(
    !limits.buckets?.length && (limits.session || limits.weekly || limits.monthly)
  )
  const showInlineBars =
    isSpendWithoutLimit(limits.extraUsage) ||
    (detailed && usageMode === 'verbose' && hasPrimaryInlineWindows)
  const headline = showInlineBars ? null : getAccountUsageWindow(limits, t)
  const resetAt = validResetAt(headline?.resetsAt)
  const now = useResetCountdownClock([resetAt])
  if (showInlineBars) {
    return <InlineUsageBars limits={limits} isFetching={isFetching} />
  }
  if (!headline) {
    if (usedSections(limits, t).length > 0) {
      // Why: Fable alone says nothing about ordinary requests, so the account reads as unchecked.
      return <AccountUsageNotChecked provider={limits.provider} />
    }
    if (isClaudeAccountNotChecked(limits)) {
      if (!limits.usageMetadata?.awaitsClaudeRun) {
        return <AccountUsageUnavailable />
      }
      return (
        <span className="flex min-h-7 items-center justify-end text-right text-[11px] text-muted-foreground">
          {t('auto.components.status.bar.tooltip.claude.waiting.label', 'Updates when Claude runs')}
        </span>
      )
    }
    if (limits.status !== 'error') {
      return null
    }
    const state = getUsageRosterRowState(limits, false, t)
    return (
      <span className="flex min-h-7 items-center justify-end text-3xs text-muted-foreground">
        {state.kind === 'sign-in'
          ? t('auto.components.status.bar.StatusBar.f19a63e7cd', 'Sign in to see usage')
          : state.statusLabel}
      </span>
    )
  }
  const poolLabel = formatSummaryPoolGroupLabel(limits, headline)
  const usageLabel = formatUsagePercentageLabel(headline.usedPercent, display, t)
  const resetCaption = formatResetsInCaption(resetAt, now, intlLocale, t)
  // Show Antigravity's other pool whenever either pool is near/at exhaustion so multi-account rows stay scannable.
  const secondary =
    limits.provider === 'antigravity'
      ? getUsageHealthTone(headline.usedPercent) === 'urgent'
        ? getTopScopedSection(limits, t)
        : getUrgentScopedSection(limits, t)
      : null
  const secondaryPoolLabel =
    secondary && isGroupedUsagePool(secondary.window) ? secondary.label : null
  const windowLabel = formatHeadlineWindowLabel(limits, headline, t)
  const primaryAria = [poolLabel, windowLabel, usageLabel].filter(Boolean).join(' ')
  const ariaLabel = [
    primaryAria,
    resetCaption,
    secondary && secondaryPoolLabel
      ? `${secondaryPoolLabel} ${formatUsagePercentageLabel(secondary.window.usedPercent, display, t)}`
      : null
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
  const line = (
    <div
      role="img"
      aria-label={ariaLabel}
      className={`flex min-w-0 flex-col items-end ${isFetching ? 'animate-pulse motion-reduce:animate-none' : ''}`}
    >
      <div className="flex w-full min-w-0 items-center justify-end gap-2">
        {/* Why wrap and clip: without room, the window name drops to a hidden second line. */}
        {poolLabel || windowLabel ? (
          <span className="flex h-[1lh] min-w-0 flex-wrap content-start justify-end gap-x-2 overflow-hidden text-2xs text-muted-foreground">
            {poolLabel ? (
              <span className="min-w-0 truncate" title={inSurface ? undefined : poolLabel}>
                {poolLabel}
              </span>
            ) : null}
            {windowLabel ? (
              <span className="shrink-0 @max-[10rem]/usage:hidden">{windowLabel}</span>
            ) : null}
          </span>
        ) : null}
        {/* Why health: account rows only render inside a provider's details card. */}
        <UsageBar
          usedPercent={headline.usedPercent}
          display={display}
          tone="health"
          className="h-[5px] w-[30px] shrink-0"
          trackClassName={STRONG_USAGE_TRACK_CLASS}
        />
        <UsageValue
          usedPercent={headline.usedPercent}
          display={display}
          className="w-9 shrink-0 text-right text-xs font-medium"
        />
      </div>
      {resetCaption ? (
        <span
          data-usage-reset-caption
          className="max-w-full truncate text-3xs tabular-nums text-muted-foreground"
        >
          {resetCaption}
        </span>
      ) : null}
      {secondary && secondaryPoolLabel ? (
        <span
          data-usage-secondary-pool
          title={
            inSurface
              ? undefined
              : `${fullUsageSection(limits, secondary.window, t).label}: ${formatUsagePercentageLabel(secondary.window.usedPercent, display, t)}`
          }
          className="max-w-full truncate text-3xs tabular-nums text-muted-foreground"
        >
          {`${secondaryPoolLabel} ${formatBareUsagePercentage(secondary.window.usedPercent, display, t)}`}
        </span>
      ) : null}
    </div>
  )
  return (
    <UsageReadingTooltip
      account
      read={() =>
        formatUsageRowReading(limits, display, now, t, fullUsageSection(limits, headline, t))
      }
    >
      {line}
    </UsageReadingTooltip>
  )
}

function matchesClaudeReadingAccount(
  target: ClaudeStatusSwitchTarget,
  limits: ProviderRateLimits
): boolean {
  const reading = limits.usageMetadata?.readingAccount
  if (!reading) {
    return true
  }
  if (reading.runtime !== target.runtimeTarget.runtime) {
    return false
  }
  if (
    reading.runtime === 'wsl' &&
    target.runtimeTarget.wslDistro &&
    claudeAccountDistroKey(reading.wslDistro) !==
      claudeAccountDistroKey(target.runtimeTarget.wslDistro)
  ) {
    return false
  }
  if (reading.accountId === null && target.runsOnSystemDefault) {
    return true
  }
  return reading.accountId === target.id || reading.accountId === target.usageAccountId
}

export function renderClaudeRowUsage(
  target: ClaudeStatusSwitchTarget,
  inactive: { isFetching: boolean; rateLimits: ProviderRateLimits | null } | undefined,
  liveActive: ProviderRateLimits | null,
  hasRemote: boolean
): React.ReactNode {
  const active =
    target.active &&
    !target.needsSignIn &&
    liveActive &&
    matchesClaudeReadingAccount(target, liveActive)
  const limits = active ? liveActive : inactive?.rateLimits
  // A lapsed-token reading says nothing new while a fresh read is in flight.
  if (!active && inactive?.isFetching && (!limits || isClaudeAccountNotChecked(limits))) {
    return <AccountUsageReading />
  }
  if (limits) {
    const fetching = active ? liveActive.status === 'fetching' : Boolean(inactive?.isFetching)
    return <AccountUsageGauge limits={limits} isFetching={fetching} detailed />
  }
  // Why local only: an older host publishes no per-account readings, so "unavailable" could be false.
  return claudeInactiveUsageId(target) && !hasRemote ? <AccountUsageUnavailable /> : null
}
