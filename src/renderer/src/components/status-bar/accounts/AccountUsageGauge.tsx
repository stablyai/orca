import React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  rateLimitResetTimes,
  withoutResetWindows
} from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { normalizeStatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  getTightestUsageResetAt,
  getTightestUsageSection,
  getTopScopedSection,
  getUrgentScopedSection,
  usedSections
} from '../usage/usage-headline-sections'
import { formatResetsInCaption } from '../usage/usage-reset-caption'
import { useResetCountdownClock, useResetExpiryClock } from '../usage/useResetCountdownClock'
import { getUsageRosterRowState } from '../usage/usage-roster-row-state'
import { isClaudeUsageWaitingForClaude } from '../../../../../shared/agent-usage/status-copy/usage-error-copy'
import {
  formatBareUsagePercentage,
  formatScopedUsageTitle,
  formatUsagePercentageLabel
} from '../usage/usage-percentage-label'
import { getUsageHealthTone } from '../usage/usage-health-tone'
import { UsageBar, UsageValue } from '../usage/usage-meter'
import { formatSummaryPoolGroupLabel } from '../usage/usage-pool-label'
import { InlineUsageBars } from '../usage/InlineProviderUsage'
import { claudeInactiveUsageId } from '../../../../../shared/agent-accounts/claude/claude-system-default-usage'
import { claudeAccountDistroKey } from '../../../../../shared/claude-account-identity'
import type { ClaudeStatusSwitchTarget } from './status-bar-runtime-targets'

export function useNotCheckedDescription(): string {
  const t = useTranslate()
  return t('auto.components.status.bar.tooltip.claude.waiting.label', 'Updates when Claude runs')
}

/** Muted state for an account whose usage read is in flight. */
export function AccountUsageReading(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span data-usage-reading className="flex justify-end text-[11px] text-muted-foreground">
      {t('accounts.usageRead.reading', 'Reading usage…')}
    </span>
  )
}

/** Muted state for an account whose read ended without a reading; the reason is a tooltip. */
export function AccountUsageUnavailable({ reason }: { reason?: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      data-usage-unavailable
      title={reason ?? t('accounts.usageRead.failed', "Orca couldn't read this account's usage")}
      className="flex justify-end text-[11px] text-muted-foreground"
    >
      {t('auto.components.status.bar.tooltip.f8b8dbed85', 'Usage unavailable')}
    </span>
  )
}

/** Muted placeholder for a reading that says nothing about ordinary requests (Fable only). */
export function AccountUsageNotChecked(): React.JSX.Element {
  const t = useTranslate()
  const description = useNotCheckedDescription()
  return (
    <span
      data-usage-not-checked
      title={description}
      className="flex justify-end text-[11px] text-muted-foreground"
    >
      {t('auto.components.status.bar.UsageRosterPanel.notChecked', 'Not checked')}
    </span>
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
  limits,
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
  const notCheckedDescription = useNotCheckedDescription()
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const usageMode = normalizeStatusBarUsageMode(useAppStoreKey('statusBarUsageMode'))
  const expiryNow = useResetExpiryClock(rateLimitResetTimes(limits))
  const current = withoutResetWindows(limits, expiryNow)
  // Keep Fable-only accounts on the unchecked fallback; Detailed rows expand only when primary windows exist.
  const hasPrimaryInlineWindows = Boolean(
    !current.buckets?.length && (current.session || current.weekly || current.monthly)
  )
  const showInlineBars = detailed && usageMode === 'verbose' && hasPrimaryInlineWindows
  const headline = showInlineBars ? null : getTightestUsageSection(current, t)
  const resetAt = headline ? getTightestUsageResetAt(current, headline, t) : null
  const countdownNow = useResetCountdownClock([resetAt], !showInlineBars)
  const now = Math.max(expiryNow, countdownNow)
  if (showInlineBars) {
    return <InlineUsageBars limits={limits} isFetching={isFetching} />
  }
  if (!headline) {
    if (usedSections(current, t).length > 0) {
      // Why: Fable alone says nothing about ordinary requests, so the account reads as unchecked.
      return <AccountUsageNotChecked />
    }
    if (isClaudeAccountNotChecked(current)) {
      return isFetching ? (
        <AccountUsageReading />
      ) : (
        <AccountUsageUnavailable reason={notCheckedDescription} />
      )
    }
    if (current.status !== 'error') {
      return isFetching ? <AccountUsageReading /> : null
    }
    const state = getUsageRosterRowState(current, false, t)
    return (
      <span className="flex justify-end text-3xs text-muted-foreground">
        {state.kind === 'sign-in'
          ? t('auto.components.status.bar.StatusBar.f19a63e7cd', 'Sign in to see usage')
          : state.statusLabel}
      </span>
    )
  }
  const poolLabel = formatSummaryPoolGroupLabel(current, headline.window)
  const usageLabel = formatUsagePercentageLabel(headline.window.usedPercent, display, t)
  const resetCaption = formatResetsInCaption(resetAt, now, intlLocale, t)
  // Show Antigravity's other pool whenever either pool is near/at exhaustion so multi-account rows stay scannable.
  const secondary =
    current.provider === 'antigravity'
      ? getUsageHealthTone(headline.window.usedPercent) === 'urgent'
        ? getTopScopedSection(current, t)
        : getUrgentScopedSection(current, t)
      : null
  const secondaryPoolLabel = secondary
    ? formatSummaryPoolGroupLabel(current, secondary.window)
    : null
  const primaryAria = poolLabel ? `${poolLabel} ${usageLabel}` : usageLabel
  const ariaLabel = [
    primaryAria,
    secondary && secondaryPoolLabel
      ? `${secondaryPoolLabel} ${formatUsagePercentageLabel(secondary.window.usedPercent, display, t)}`
      : null,
    resetCaption
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
  return (
    <div
      role="img"
      aria-label={ariaLabel}
      className={`flex min-w-0 flex-col items-end ${isFetching ? 'animate-pulse motion-reduce:animate-none' : ''}`}
    >
      <div className="flex w-full min-w-0 items-center justify-end gap-2">
        {poolLabel ? (
          <span className="min-w-0 truncate text-2xs text-muted-foreground" title={poolLabel}>
            {poolLabel}
          </span>
        ) : null}
        {/* Why health: account rows only render inside a provider's details card. */}
        <UsageBar
          usedPercent={headline.window.usedPercent}
          display={display}
          tone="health"
          className="h-[5px] w-[30px] shrink-0"
        />
        <UsageValue
          usedPercent={headline.window.usedPercent}
          display={display}
          className="w-9 shrink-0 text-right text-xs font-medium"
        />
      </div>
      {secondary && secondaryPoolLabel ? (
        <span
          data-usage-secondary-pool
          title={formatScopedUsageTitle(current, secondary, display, t)}
          className="max-w-full truncate text-3xs tabular-nums text-muted-foreground"
        >
          {`${secondaryPoolLabel} ${formatBareUsagePercentage(secondary.window.usedPercent, display, t)}`}
        </span>
      ) : null}
      {resetCaption ? (
        <span
          data-usage-reset-caption
          className="max-w-full truncate text-3xs tabular-nums text-muted-foreground"
        >
          {resetCaption}
        </span>
      ) : null}
    </div>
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
