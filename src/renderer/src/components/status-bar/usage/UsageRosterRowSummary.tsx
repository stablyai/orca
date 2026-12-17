import React from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatPrepaidBalanceSummary } from '../../../../../shared/agent-usage/display/prepaid-balance-format'
import {
  getTopScopedSection,
  getUrgentScopedSection,
  getUsageHeadlineSection,
  type UsageSection
} from './usage-headline-sections'
import {
  formatLocalizedResetDuration,
  formatResetsInCaption,
  validResetAt
} from './usage-reset-caption'
import { getBlockedUsageWindows } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { formatBareUsagePercentage, formatScopedUsageTitle } from './usage-percentage-label'
import { getUsageHealthTone } from './usage-health-tone'
import { UsageBar, UsagePaceDelta, UsageValue } from './usage-meter'
import { formatSummaryPoolGroupLabel } from './usage-pool-label'
import { evaluateUsagePace, getUsagePaceTextStyle } from '@/lib/usage-pace'

function ScopedUsageFlag({
  p,
  section,
  display,
  now,
  className
}: {
  p: ProviderRateLimits
  section: UsageSection
  display: UsagePercentageDisplay
  now: number
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const label = formatSummaryPoolGroupLabel(p, section.window) ?? section.label
  const pace = evaluateUsagePace(section.window, now)
  return (
    <span
      data-usage-scoped-urgent
      title={formatScopedUsageTitle(p, section, display, t)}
      className={
        className
          ? `shrink-0 text-2xs tabular-nums text-muted-foreground ${className}`
          : 'shrink-0 text-2xs tabular-nums text-muted-foreground'
      }
    >
      {`${label} `}
      <span className="usage-pace-text" style={getUsagePaceTextStyle(pace.color)}>
        {formatBareUsagePercentage(section.window.usedPercent, display, t)}
      </span>
    </span>
  )
}

export function UsageRosterRowSummary({
  p,
  display,
  now
}: {
  p: ProviderRateLimits
  display: UsagePercentageDisplay
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const headline = getUsageHeadlineSection(p, t)
  if (!headline && p.prepaidBalance) {
    return (
      <span
        data-usage-balance
        className="ml-auto shrink-0 text-right text-[12px] font-medium tabular-nums text-foreground"
      >
        {formatPrepaidBalanceSummary(p.prepaidBalance)}
      </span>
    )
  }
  if (!headline) {
    // Why: a Fable/MCP-only reading is still a reading; show it where the value goes, at any level.
    const only = getTopScopedSection(p, t)
    const onlyPace = only ? evaluateUsagePace(only.window, now) : null
    return (
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {only ? (
          <span
            data-usage-scoped-only
            title={formatScopedUsageTitle(p, only, display, t)}
            className="text-right text-[12px] font-medium tabular-nums"
          >
            <span className="text-[11px] font-normal text-muted-foreground">{only.label}</span>{' '}
            <span
              className="usage-pace-text"
              style={onlyPace ? getUsagePaceTextStyle(onlyPace.color) : undefined}
            >
              {formatBareUsagePercentage(only.window.usedPercent, display, t)}
            </span>
          </span>
        ) : (
          <span data-usage-not-checked className="text-[11px] text-muted-foreground">
            {t('auto.components.status.bar.UsageRosterPanel.notChecked', 'No reading yet')}
          </span>
        )}
      </span>
    )
  }
  const poolLabel = formatSummaryPoolGroupLabel(p, headline.window)
  const headlineUrgent = getUsageHealthTone(headline.window.usedPercent) === 'urgent'
  // Show Antigravity's secondary pool whenever either pool is urgent; other providers keep reset when primary is urgent.
  const scoped = headlineUrgent
    ? p.provider === 'antigravity'
      ? getTopScopedSection(p, t)
      : null
    : getUrgentScopedSection(p, t)
  // Why: a window blocked by a spent one frees nothing at its own reset; name the blocker's.
  const blocker = getBlockedUsageWindows(p).get(headline.window)
  const resetsAt = validResetAt((blocker ?? headline.window).resetsAt)
  const resetLabel =
    resetsAt === null
      ? null
      : (formatLocalizedResetDuration(resetsAt, now, intlLocale) ??
        t('auto.components.status.bar.InlineUsageBars.now', 'now'))
  return (
    <span className="ml-auto flex shrink-0 items-center gap-2">
      {scoped ? (
        <>
          <ScopedUsageFlag
            p={p}
            section={scoped}
            display={display}
            now={now}
            className={poolLabel ? '@max-[380px]:hidden' : undefined}
          />
          {poolLabel ? (
            <span
              aria-hidden="true"
              className="text-2xs text-muted-foreground/50 @max-[380px]:hidden"
            >
              ·
            </span>
          ) : null}
        </>
      ) : resetLabel ? (
        <span className="flex items-center gap-1.5 @max-[340px]:hidden">
          <span
            data-usage-reset
            aria-label={formatResetsInCaption(resetsAt, now, intlLocale, t) ?? undefined}
            className="text-2xs text-muted-foreground"
          >
            {resetLabel}
          </span>
          {!blocker ? (
            <UsagePaceDelta window={headline.window} now={now} className="text-2xs opacity-85" />
          ) : null}
        </span>
      ) : null}
      {poolLabel ? (
        <span className="max-w-24 truncate text-2xs text-muted-foreground" title={poolLabel}>
          {poolLabel}
        </span>
      ) : null}
      <UsageBar
        usedPercent={headline.window.usedPercent}
        display={display}
        tone={blocker ? 'plain' : 'pace'}
        window={headline.window}
        now={now}
        className="h-[6px] w-[44px]"
      />
      <UsageValue
        usedPercent={headline.window.usedPercent}
        display={display}
        window={blocker ? undefined : headline.window}
        now={now}
        className="w-9 text-right text-[12px] font-medium"
      />
    </span>
  )
}
