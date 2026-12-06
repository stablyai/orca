import React from 'react'
import { useAppStore } from '../../../store'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { getTightestUsageSection, usedSections } from '../usage/usage-headline-sections'
import { getUsageRosterRowState } from '../usage/usage-roster-row-state'
import { isClaudeUsageWaitingForClaude } from '../../../../../shared/agent-usage/status-copy/usage-error-copy'
import { formatUsagePercentageLabel } from '../usage/usage-percentage-label'
import {
  formatLocalizedResetDuration,
  formatResetsInCaption,
  validResetAt
} from '../usage/usage-reset-caption'
import { useResetCountdownClock } from '../usage/useResetCountdownClock'
import { UsageBar, UsageValue } from '../usage/usage-meter'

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

function AntigravityAccountReset({
  limits,
  window,
  children
}: {
  limits: ProviderRateLimits
  window: RateLimitWindow
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const sections = usedSections(limits, t)
  const now = useResetCountdownClock(sections.map((section) => section.window.resetsAt))
  const label = sections.find((section) => section.window === window)?.label
  const at = validResetAt(window.resetsAt)
  const duration =
    at === null
      ? null
      : (formatLocalizedResetDuration(at, now, locale) ??
        t('auto.components.status.bar.InlineUsageBars.now', 'now'))
  const captions = sections.map((section) => {
    const reset = formatResetsInCaption(section.window.resetsAt, now, locale, t)
    return reset ? `${section.label} · ${reset}` : section.label
  })
  const details = captions.join('\n')
  const otherWindows = captions.filter((_, i) => sections[i].window !== window).join('\n')

  return (
    <div
      role="group"
      aria-label={label}
      aria-description={details}
      title={details}
      className="pointer-events-auto"
    >
      {children}
      <span className="flex justify-end gap-1 text-2xs text-muted-foreground">
        <span className="truncate">{label}</span>
        {duration && <span className="shrink-0 tabular-nums">· {duration}</span>}
      </span>
      {otherWindows && (
        <span className="sr-only text-right text-2xs whitespace-pre-line text-muted-foreground group-focus-visible/account:not-sr-only group-focus-visible/account:block">
          {otherWindows}
        </span>
      )}
    </div>
  )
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
  const gauge = (
    <div
      role="img"
      aria-label={formatUsagePercentageLabel(headline.window.usedPercent, display, t)}
      className={`flex items-center justify-end gap-2 ${isFetching ? 'animate-pulse motion-reduce:animate-none' : ''}`}
    >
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
        className="w-9 text-right text-xs font-medium"
      />
    </div>
  )
  return limits.provider === 'antigravity' ? (
    <AntigravityAccountReset limits={limits} window={headline.window}>
      {gauge}
    </AntigravityAccountReset>
  ) : (
    gauge
  )
}
