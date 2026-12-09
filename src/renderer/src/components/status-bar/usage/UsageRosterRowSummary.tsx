import { useAppStore } from '@/store'
import React from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatPrepaidBalanceSummary } from '../../../../../shared/agent-usage/display/prepaid-balance-format'
import {
  getPreferredWeeklySection,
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
import { formatBareUsagePercentage, formatScopedUsageTitle } from './usage-percentage-label'
import { getUsageHealthTone } from './usage-health-tone'
import { UsageBar, UsageValue } from './usage-meter'
import { formatSummaryPoolGroupLabel } from './usage-pool-label'

function ScopedUsageFlag({
  p,
  section,
  display,
  className
}: {
  p: ProviderRateLimits
  section: UsageSection
  display: UsagePercentageDisplay
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const label = formatSummaryPoolGroupLabel(p, section.window) ?? section.label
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
      {`${label} ${formatBareUsagePercentage(section.window.usedPercent, display, t)}`}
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
  const preferWeekly = useAppStore((state) => state.statusBarWeeklyOnly)
  const weekly = getPreferredWeeklySection(p, preferWeekly, t)
  const headline = weekly ?? getUsageHeadlineSection(p, t)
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
    return (
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {only ? (
          <span
            data-usage-scoped-only
            title={formatScopedUsageTitle(p, only, display, t)}
            className="text-right text-[12px] font-medium tabular-nums"
          >
            <span className="text-[11px] font-normal text-muted-foreground">{only.label}</span>{' '}
            {formatBareUsagePercentage(only.window.usedPercent, display, t)}
          </span>
        ) : (
          <span data-usage-not-checked className="text-[11px] text-muted-foreground">
            {t('auto.components.status.bar.UsageRosterPanel.notChecked', 'Not checked')}
          </span>
        )}
      </span>
    )
  }
  // Why: a selected weekly pool already names itself; only the automatic headline needs main's group label.
  const poolLabel = weekly ? null : formatSummaryPoolGroupLabel(p, headline.window)
  const headlineUrgent = getUsageHealthTone(headline.window.usedPercent) === 'urgent'
  // Show Antigravity's secondary pool whenever either pool is urgent; other providers keep reset when primary is urgent.
  const scoped = weekly
    ? null
    : headlineUrgent
      ? p.provider === 'antigravity'
        ? getTopScopedSection(p, t)
        : null
      : getUrgentScopedSection(p, t)
  const resetsAt = validResetAt(headline.window.resetsAt)
  const resetLabel =
    resetsAt === null
      ? null
      : (formatLocalizedResetDuration(resetsAt, now, intlLocale) ??
        t('auto.components.status.bar.InlineUsageBars.now', 'now'))
  return (
    <span className="ml-auto flex shrink-0 items-center gap-2">
      {weekly?.scoped ? (
        <span className="text-2xs text-muted-foreground">{weekly.label}</span>
      ) : scoped ? (
        <>
          <ScopedUsageFlag
            p={p}
            section={scoped}
            display={display}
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
        <span
          data-usage-reset
          aria-label={formatResetsInCaption(resetsAt, now, intlLocale, t) ?? undefined}
          className="text-2xs text-muted-foreground @max-[340px]:hidden"
        >
          {resetLabel}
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
        className="h-[5px] w-[30px]"
      />
      <UsageValue
        usedPercent={headline.window.usedPercent}
        display={display}
        className="w-9 text-right text-[12px] font-medium"
      />
    </span>
  )
}
