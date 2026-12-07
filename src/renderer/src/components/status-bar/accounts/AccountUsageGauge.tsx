import React from 'react'
import { useAppStore } from '../../../store'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { useTranslate } from '@/i18n/use-translate'
import {
  getTightestUsageSection,
  getTopScopedSection,
  usedSections
} from '../usage/usage-headline-sections'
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

export function useNotCheckedDescription(): string {
  const t = useTranslate()
  return t('auto.components.status.bar.tooltip.claude.waiting.label', 'Updates when Claude runs')
}

/** Muted placeholder for an account Orca has not read yet; the reason is a tooltip, not visible text. */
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

/** One mini bar and value per account, for its tightest primary window (5h or weekly). */
export function AccountUsageGauge({
  limits,
  isFetching
}: {
  limits: ProviderRateLimits
  isFetching: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const display = normalizeUsagePercentageDisplay(
    useAppStore((state) => state.usagePercentageDisplay)
  )
  const headline = getTightestUsageSection(limits, t)
  if (!headline) {
    if (usedSections(limits, t).length > 0 || isClaudeAccountNotChecked(limits)) {
      // Why: Fable alone says nothing about ordinary requests, so the account reads as unchecked.
      return <AccountUsageNotChecked />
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
  const secondary = limits.provider === 'antigravity' ? getTopScopedSection(limits, t) : null
  const secondaryPoolLabel = secondary
    ? formatSummaryPoolGroupLabel(limits, secondary.window)
    : null
  // Show the other pool whenever either pool is near/at exhaustion so multi-account rows stay scannable.
  const showSecondary =
    secondary !== null &&
    secondaryPoolLabel !== null &&
    (getUsageHealthTone(secondary.window.usedPercent) === 'urgent' ||
      getUsageHealthTone(headline.window.usedPercent) === 'urgent')
  const primaryAria = poolLabel ? `${poolLabel} ${usageLabel}` : usageLabel
  const ariaLabel =
    showSecondary && secondary && secondaryPoolLabel
      ? `${primaryAria} · ${secondaryPoolLabel} ${formatUsagePercentageLabel(secondary.window.usedPercent, display, t)}`
      : primaryAria
  const gaugeRow = (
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
  )
  return (
    <div
      role="img"
      aria-label={ariaLabel}
      className={`flex min-w-0 flex-col items-end ${isFetching ? 'animate-pulse motion-reduce:animate-none' : ''}`}
    >
      {gaugeRow}
      {showSecondary && secondary && secondaryPoolLabel ? (
        <span
          data-usage-secondary-pool
          title={formatScopedUsageTitle(limits, secondary, display, t)}
          className="max-w-full truncate text-3xs tabular-nums text-muted-foreground"
        >
          {`${secondaryPoolLabel} ${formatBareUsagePercentage(secondary.window.usedPercent, display, t)}`}
        </span>
      ) : null}
    </div>
  )
}
