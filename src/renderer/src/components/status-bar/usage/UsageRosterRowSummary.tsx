import React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatBalanceOnlyLabel } from './format-compact-extra-usage'
import {
  shortUsageLabel,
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
import { isSpendWithoutLimit } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { getBlockedUsageWindows } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { formatBlockedUsageReason } from './usage-blocked-reason'
import { formatBareUsagePercentage, formatScopedUsageTitle } from './usage-percentage-label'
import { getUsageHealthTone } from './usage-health-tone'
import { UsageBar, UsageValue } from './usage-meter'
import { formatWindowLabel } from './rate-limit-window-localized-label'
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
  const quota = useAppStoreKey('usageQuotaWindow')
  const headline = getUsageHeadlineSection(p, t, 'primary', quota)
  const showSpend = isSpendWithoutLimit(p.extraUsage)
  if (!headline && (p.prepaidBalance || showSpend)) {
    const scoped = showSpend ? getTopScopedSection(p, t) : null
    return (
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {scoped ? <ScopedUsageFlag p={p} section={scoped} display={display} /> : null}
        <span
          data-usage-balance
          className="text-right text-[12px] font-medium tabular-nums text-foreground"
        >
          {formatBalanceOnlyLabel(p, t)}
        </span>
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
            {t('auto.components.status.bar.UsageRosterPanel.notChecked', 'No reading yet')}
          </span>
        )}
      </span>
    )
  }
  const poolGroupLabel = formatSummaryPoolGroupLabel(p, headline.window)
  const windowLabel =
    headline.window.windowMinutes > 0 &&
    !p.buckets?.some((bucket) => bucket === headline.window && !bucket.group)
      ? shortUsageLabel(p, headline, false, t)
      : poolGroupLabel
  const headlineUrgent = getUsageHealthTone(headline.window.usedPercent) === 'urgent'
  // Show Antigravity's secondary pool whenever either pool is urgent; other providers keep reset when primary is urgent.
  const scoped = headlineUrgent
    ? p.provider === 'antigravity'
      ? getTopScopedSection(p, t)
      : null
    : getUrgentScopedSection(p, t)
  // Why: a window blocked by a spent one frees nothing at its own reset; name the blocker's.
  const blocker = getBlockedUsageWindows(p).get(headline.window)
  const reason = formatBlockedUsageReason(p, blocker, now, t)
  const resetsAt = validResetAt((blocker ?? headline.window).resetsAt)
  // Why the period: "now" beside an assumed 0% would read as a reset still to come.
  const period = headline.window.windowMinutes
  const resetLabel =
    resetsAt === null
      ? null
      : (formatLocalizedResetDuration(resetsAt, now, intlLocale) ??
        (period > 0 && !windowLabel ? formatWindowLabel(period) : null))
  return (
    <span className="ml-auto flex shrink-0 items-center gap-2" title={reason ?? undefined}>
      {scoped ? (
        <>
          <ScopedUsageFlag
            p={p}
            section={scoped}
            display={display}
            className={poolGroupLabel ? '@max-[380px]:hidden' : undefined}
          />
          {windowLabel ? (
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
      {windowLabel ? (
        <span className="max-w-24 truncate text-2xs text-muted-foreground" title={windowLabel}>
          {windowLabel}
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
