import React from 'react'
import { cn } from '@/lib/class-names'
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
import { formatBareUsagePercentage, formatScopedUsageTitle } from './usage-percentage-label'
import { getUsageHealthTone } from './usage-health-tone'
import { UsageBar, UsageValue } from './usage-meter'
import { formatSummaryPoolGroupLabel } from './usage-pool-label'

function ScopedUsageFlag({
  p,
  section,
  display
}: {
  p: ProviderRateLimits
  section: UsageSection
  display: UsagePercentageDisplay
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      data-usage-scoped-urgent
      title={formatScopedUsageTitle(p, section, display, t)}
      className="max-w-24 min-w-10 shrink truncate text-right text-[11px] text-muted-foreground"
    >
      {`${section.label} ${formatBareUsagePercentage(section.window.usedPercent, display, t)}`}
    </span>
  )
}

export function UsageRosterRowSummary({
  p,
  display,
  now,
  className
}: {
  p: ProviderRateLimits
  display: UsagePercentageDisplay
  now: number
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const headline = getUsageHeadlineSection(p, t)
  if (!headline && p.prepaidBalance) {
    return (
      <span
        data-usage-balance
        title={formatPrepaidBalanceSummary(p.prepaidBalance)}
        className={cn(
          'ml-auto min-w-0 truncate text-right text-[12px] font-medium tabular-nums text-foreground',
          className
        )}
      >
        {formatPrepaidBalanceSummary(p.prepaidBalance)}
      </span>
    )
  }
  if (!headline) {
    // Why: a Fable/MCP-only reading is still a reading; show it where the value goes, at any level.
    const only = getTopScopedSection(p, t)
    return (
      <span className={cn('ml-auto flex min-w-0 items-center gap-2', className)}>
        {only ? (
          <span
            data-usage-scoped-only
            title={formatScopedUsageTitle(p, only, display, t)}
            className="min-w-0 truncate text-right text-[12px] font-medium tabular-nums"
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
  const poolLabel = formatSummaryPoolGroupLabel(p, headline.window)
  const scoped = getUrgentScopedSection(p, t)
  // Why: a nearly spent headline needs its own reset more than a scoped flag the Detailed line repeats.
  const showScoped = scoped !== null && getUsageHealthTone(headline.window.usedPercent) !== 'urgent'
  const resetsAt = validResetAt(headline.window.resetsAt)
  const resetLabel =
    resetsAt === null
      ? null
      : (formatLocalizedResetDuration(resetsAt, now, intlLocale) ??
        t('auto.components.status.bar.InlineUsageBars.now', 'now'))
  return (
    <span
      data-usage-summary=""
      className={cn(
        'ml-auto flex items-center gap-2',
        showScoped ? 'min-w-[122px]' : 'min-w-[74px]',
        resetLabel && !showScoped && '@min-[340px]:min-w-[122px]',
        poolLabel &&
          (showScoped || resetLabel ? '@min-[400px]:min-w-[162px]' : '@min-[400px]:min-w-[114px]'),
        className
      )}
    >
      {poolLabel ? (
        <span
          data-usage-pool=""
          className="max-w-24 min-w-8 shrink-[4] truncate text-right text-[11px] text-muted-foreground @max-[400px]:hidden"
          title={poolLabel}
        >
          {poolLabel}
        </span>
      ) : null}
      {showScoped && scoped ? (
        <ScopedUsageFlag p={p} section={scoped} display={display} />
      ) : resetLabel ? (
        <span
          data-usage-reset
          aria-label={formatResetsInCaption(resetsAt, now, intlLocale, t) ?? undefined}
          title={formatResetsInCaption(resetsAt, now, intlLocale, t) ?? undefined}
          className="max-w-20 min-w-10 shrink truncate text-right text-[11px] text-muted-foreground @max-[340px]:hidden"
        >
          {resetLabel}
        </span>
      ) : null}
      <UsageBar
        usedPercent={headline.window.usedPercent}
        display={display}
        className="h-[5px] w-[30px] shrink-0"
      />
      <UsageValue
        usedPercent={headline.window.usedPercent}
        display={display}
        className="w-9 shrink-0 text-right text-[12px] font-medium"
      />
    </span>
  )
}
