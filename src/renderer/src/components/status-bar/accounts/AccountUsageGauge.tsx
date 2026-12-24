import React, { useContext } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { normalizeStatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  getProviderDisplayName,
  isSpendWithoutLimit
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import {
  getTightestUsageResetAt,
  getTightestUsageSection,
  getFlaggedScopedSection,
  usedSections
} from '../usage/usage-headline-sections'
import { formatResetsInCaption } from '../usage/usage-reset-caption'
import { useResetCountdownClock } from '../usage/useResetCountdownClock'
import { getUsageRosterRowState } from '../usage/usage-roster-row-state'
import { isClaudeUsageWaitingForClaude } from '../../../../../shared/agent-usage/status-copy/usage-error-copy'
import {
  formatBareUsagePercentage,
  formatUsagePercentageLabel,
  formatUsageRowReading,
  fullUsageSection
} from '../usage/usage-percentage-label'
import { UsageReadingTooltip, useUsageReadingSurface } from '../usage/UsageReadingTooltip'
import { UsageBar, UsageValue } from '../usage/usage-meter'
import { formatSummaryPoolGroupLabel } from '../usage/usage-pool-label'
import { InlineUsageBars } from '../usage/InlineProviderUsage'
import { formatCompactExtraUsage } from '../usage/format-compact-extra-usage'
import { UsageLimitLines, UsageListContext } from '../usage/UsageLimitLines'
import { LiveAccountUsage } from './AccountUsageList'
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
  const why = reason ?? t('accounts.usageRead.failed', "Orca couldn't read this account's usage")
  const line = (
    <span data-usage-unavailable className="flex justify-end text-[11px] text-muted-foreground">
      {t('auto.components.status.bar.tooltip.f8b8dbed85', 'Usage unavailable')}
    </span>
  )
  return (
    <UsageReadingTooltip read={() => why} title={why}>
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
    <span data-usage-not-checked className="flex justify-end text-[11px] text-muted-foreground">
      {t('auto.components.status.bar.UsageRosterPanel.notChecked', 'No reading yet')}
    </span>
  )
  return (
    <UsageReadingTooltip read={() => description} title={description}>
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

/** Every limit in the account popover's list; in chat's picker one mini bar and value, or all windows in Detailed. */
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
  const inSurface = useUsageReadingSurface()
  const display = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const usageMode = normalizeStatusBarUsageMode(useAppStoreKey('statusBarUsageMode'))
  // Keep Fable-only accounts on the unchecked fallback; Detailed rows expand only when primary windows exist.
  const hasPrimaryInlineWindows = Boolean(
    !limits.buckets?.length && (limits.session || limits.weekly || limits.monthly)
  )
  const inList = useContext(UsageListContext) !== null
  const spend = isSpendWithoutLimit(limits.extraUsage)
  const showInlineBars =
    spend || (detailed && !inList && usageMode === 'verbose' && hasPrimaryInlineWindows)
  const headline = showInlineBars ? null : getTightestUsageSection(limits, t)
  const resetAt = headline ? getTightestUsageResetAt(limits, headline, t) : null
  const now = useResetCountdownClock([resetAt], !inList)
  if (inList && (headline || spend)) {
    return (
      <>
        <UsageLimitLines
          limits={limits}
          sections={usedSections(limits, t)}
          className={isFetching ? 'animate-pulse motion-reduce:animate-none' : undefined}
        />
        {spend ? (
          <div className="col-[2/-1] text-2xs tabular-nums text-muted-foreground">
            {formatCompactExtraUsage(limits.extraUsage, t)}
          </div>
        ) : null}
      </>
    )
  }
  if (showInlineBars) {
    return <InlineUsageBars limits={limits} isFetching={isFetching} />
  }
  if (!headline) {
    if (usedSections(limits, t).length > 0) {
      // Why: Fable alone says nothing about ordinary requests, so the account reads as unchecked.
      return <AccountUsageNotChecked provider={limits.provider} />
    }
    if (isClaudeAccountNotChecked(limits)) {
      return (
        <AccountUsageUnavailable
          reason={t(
            'auto.components.status.bar.tooltip.claude.waiting.label',
            'Updates when Claude runs'
          )}
        />
      )
    }
    if (limits.status !== 'error') {
      return null
    }
    const state = getUsageRosterRowState(limits, false, t)
    return (
      <span className="flex justify-end text-3xs text-muted-foreground">
        {state.kind === 'sign-in'
          ? t('auto.components.status.bar.StatusBar.f19a63e7cd', 'Sign in to see usage')
          : state.statusLabel}
      </span>
    )
  }
  const poolLabel = formatSummaryPoolGroupLabel(limits, headline.window)
  const usageLabel = formatUsagePercentageLabel(headline.window.usedPercent, display, t)
  const resetCaption = formatResetsInCaption(resetAt, now, intlLocale, t)
  // Show Antigravity's other pool whenever either pool is near/at exhaustion so multi-account rows stay scannable.
  const secondary =
    limits.provider === 'antigravity' ? getFlaggedScopedSection(limits, headline, t) : null
  const secondaryPoolLabel = secondary
    ? formatSummaryPoolGroupLabel(limits, secondary.window)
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
  const line = (
    <div
      role="img"
      aria-label={ariaLabel}
      className={`flex min-w-0 flex-col items-end ${isFetching ? 'animate-pulse motion-reduce:animate-none' : ''}`}
    >
      <div className="flex w-full min-w-0 items-center justify-end gap-2">
        {poolLabel ? (
          <span
            className="min-w-0 truncate text-2xs text-muted-foreground"
            title={inSurface ? undefined : poolLabel}
          >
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
  return (
    <UsageReadingTooltip read={() => formatUsageRowReading(limits, display, now, t, headline)}>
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
    return target.active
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

/** The listed account the live reading belongs to, which may not be the active one. */
export function findClaudeReadingTarget(
  rows: readonly { target: ClaudeStatusSwitchTarget }[],
  limits: ProviderRateLimits
): ClaudeStatusSwitchTarget | undefined {
  const matches = rows
    .map((row) => row.target)
    .filter((target) => matchesClaudeReadingAccount(target, limits))
  return matches.find((target) => target.active) ?? matches[0]
}

/** A row's live reading if it is the account's, else its own cached one, or why it has none. */
export function renderClaudeRowUsage(
  target: ClaudeStatusSwitchTarget,
  inactive: { isFetching: boolean; rateLimits: ProviderRateLimits | null } | undefined,
  hasRemote: boolean,
  live: { limits: ProviderRateLimits | null; signedOut: boolean }
): React.ReactNode {
  if (target.needsSignIn || live.signedOut) {
    if (!target.usableAccountId) {
      return null
    }
  } else if (live.limits) {
    return <LiveAccountUsage limits={live.limits} />
  }
  const limits = inactive?.rateLimits
  // A lapsed-token reading says nothing new while a fresh read is in flight.
  if (inactive?.isFetching && (!limits || isClaudeAccountNotChecked(limits))) {
    return <AccountUsageReading />
  }
  if (limits) {
    return <AccountUsageGauge limits={limits} isFetching={inactive.isFetching} detailed />
  }
  // Why local only: an older host publishes no per-account readings, so "unavailable" could be false.
  return claudeInactiveUsageId(target) && !hasRemote ? <AccountUsageUnavailable /> : null
}
