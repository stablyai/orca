import React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { normalizeStatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { getProviderDisplayName } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { isAntigravitySecondaryBucket } from '../../../../../shared/agent-usage/rate-limits/antigravity-usage-buckets'
import {
  getTightestUsageResetAt,
  getTightestUsageSection,
  getTopScopedSection,
  getUrgentScopedSection,
  primarySections,
  usedSections
} from '../usage/usage-headline-sections'
import { formatResetsInCaption, validResetAt } from '../usage/usage-reset-caption'
import { formatTimeAgo } from '../usage/provider-usage-labels'
import { useResetCountdownClock } from '../usage/useResetCountdownClock'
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
  return (
    <span
      data-usage-not-checked
      title={description}
      className="flex justify-end text-[11px] text-muted-foreground"
    >
      {t('auto.components.status.bar.UsageRosterPanel.notChecked', 'No reading yet')}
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

/** Drop windows whose positive usage already passed its reset timestamp. */
export function withoutElapsedUsedWindows(
  limits: ProviderRateLimits,
  now: number
): ProviderRateLimits {
  const isKept = (window: RateLimitWindow): boolean => {
    const reset = validResetAt(window.resetsAt)
    return !(
      Number.isFinite(window.usedPercent) &&
      window.usedPercent > 0 &&
      reset !== null &&
      reset <= now
    )
  }
  const keep = (window: RateLimitWindow | null | undefined): RateLimitWindow | null =>
    window && isKept(window) ? window : null
  let buckets = limits.buckets?.filter(isKept)
  if (
    limits.provider === 'antigravity' &&
    buckets?.length &&
    buckets.every((bucket) => isAntigravitySecondaryBucket(limits.buckets, bucket))
  ) {
    buckets = []
  }
  const allBucketsDropped = Boolean(limits.buckets?.length && !buckets?.length)
  return {
    ...limits,
    session: allBucketsDropped ? null : keep(limits.session),
    weekly: keep(limits.weekly),
    ...(limits.fableWeekly ? { fableWeekly: keep(limits.fableWeekly) } : {}),
    ...(limits.monthly ? { monthly: keep(limits.monthly) } : {}),
    ...(limits.buckets ? { buckets } : {})
  }
}

/** Valid reset timestamps across all used windows so secondary expiry also ticks the clock. */
export function cachedUsageExpiryResetTimes(limits: ProviderRateLimits): number[] {
  return [
    limits.session,
    limits.weekly,
    limits.fableWeekly,
    limits.monthly,
    ...(limits.buckets ?? [])
  ]
    .filter((window): window is RateLimitWindow =>
      Boolean(window && Number.isFinite(window.usedPercent) && window.usedPercent > 0)
    )
    .map((window) => validResetAt(window.resetsAt))
    .filter((at): at is number => at !== null)
}

/** One mini bar and value per account, or all windows in Detailed switcher rows. */
export function AccountUsageGauge({
  limits,
  isFetching,
  detailed = false,
  cached = false
}: {
  limits: ProviderRateLimits
  isFetching: boolean
  /** Fixed-width switcher rows delegate to multi-window bars in Detailed mode; content-sized cards stay compact. */
  detailed?: boolean
  /** Cached inactive readings drop elapsed used windows instead of showing stale exhaustion. */
  cached?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const usageMode = normalizeStatusBarUsageMode(useAppStoreKey('statusBarUsageMode'))
  const rawPrimarySections = cached ? primarySections(limits, t) : []
  const cachedResetTimes = cached ? cachedUsageExpiryResetTimes(limits) : []
  const cachedNow = useResetCountdownClock(cachedResetTimes)
  const effectiveLimits = cached ? withoutElapsedUsedWindows(limits, cachedNow) : limits
  // Keep Fable-only accounts on the unchecked fallback; Detailed rows expand only when primary windows exist.
  const hasPrimaryInlineWindows = Boolean(
    !effectiveLimits.buckets?.length &&
    (effectiveLimits.session || effectiveLimits.weekly || effectiveLimits.monthly)
  )
  const showInlineBars = detailed && usageMode === 'verbose' && hasPrimaryInlineWindows
  const headline = showInlineBars ? null : getTightestUsageSection(effectiveLimits, t)
  const resetAt = headline ? getTightestUsageResetAt(effectiveLimits, headline, t) : null
  const now = useResetCountdownClock([resetAt])
  if (showInlineBars) {
    return <InlineUsageBars limits={effectiveLimits} isFetching={isFetching} />
  }
  if (!headline) {
    if (cached && rawPrimarySections.length > 0) {
      const staleReason =
        limits.updatedAt > 0
          ? t('accounts.antigravity.lastReadAgo', 'Last read {{time}}', {
              time: formatTimeAgo(limits.updatedAt, t)
            })
          : t('resourceManager.stale', 'Stale')
      return <AccountUsageUnavailable reason={staleReason} />
    }
    if (usedSections(effectiveLimits, t).length > 0) {
      // Why: Fable alone says nothing about ordinary requests, so the account reads as unchecked.
      return <AccountUsageNotChecked provider={effectiveLimits.provider} />
    }
    if (isClaudeAccountNotChecked(effectiveLimits)) {
      return (
        <AccountUsageUnavailable
          reason={t(
            'auto.components.status.bar.tooltip.claude.waiting.label',
            'Updates when Claude runs'
          )}
        />
      )
    }
    if (effectiveLimits.status !== 'error') {
      return null
    }
    const state = getUsageRosterRowState(effectiveLimits, false, t)
    return (
      <span className="flex justify-end text-3xs text-muted-foreground">
        {state.kind === 'sign-in'
          ? t('auto.components.status.bar.StatusBar.f19a63e7cd', 'Sign in to see usage')
          : state.statusLabel}
      </span>
    )
  }
  const poolLabel = formatSummaryPoolGroupLabel(effectiveLimits, headline.window)
  const usageLabel = formatUsagePercentageLabel(headline.window.usedPercent, display, t)
  const resetCaption = formatResetsInCaption(resetAt, now, intlLocale, t)
  // Show Antigravity's other pool whenever either pool is near/at exhaustion so multi-account rows stay scannable.
  const secondary =
    effectiveLimits.provider === 'antigravity'
      ? getUsageHealthTone(headline.window.usedPercent) === 'urgent'
        ? getTopScopedSection(effectiveLimits, t)
        : getUrgentScopedSection(effectiveLimits, t)
      : null
  const secondaryPoolLabel = secondary
    ? formatSummaryPoolGroupLabel(effectiveLimits, secondary.window)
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
          title={formatScopedUsageTitle(effectiveLimits, secondary, display, t)}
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
