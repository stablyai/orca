import React from 'react'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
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

// Why: the caption slot keeps 40px when shown; text-right puts any leftover floor beside the row's
// empty middle. The optional reset caption hides on narrow panels like the pool label; the urgent
// scoped flag never does (its row moves the summary under the name instead).
const CAPTION_SLOT_CLASS = 'min-w-10 shrink truncate text-right text-[11px] text-muted-foreground'
const OPTIONAL_CAPTION_CLASS = '@max-[340px]:hidden'

/**
 * The scoped window to flag beside a Compact headline (e.g. a nearly spent Fable week), or null.
 * A nearly spent headline needs its own reset more than a scoped flag the Detailed line repeats.
 */
export function urgentScopedFlagSection(p: ProviderRateLimits, t: Translate): UsageSection | null {
  const headline = getUsageHeadlineSection(p, t)
  const scoped = getUrgentScopedSection(p, t)
  if (!headline || !scoped || getUsageHealthTone(headline.window.usedPercent) === 'urgent') {
    return null
  }
  return scoped
}

/**
 * The summary's own minimum, as the sum of its visible children's floors (meter 30 + value 36 + gap
 * 8; reset caption 40 + gap 8 from 340px; scoped flag 40 + gap 8 always; pool 32 + gap 8 from
 * 400px). An intrinsic minimum would be the full text width, so localized text could never yield.
 */
function summaryFloorClass(hasCaption: boolean, hasPool: boolean, hasFlag: boolean): string {
  if (hasFlag) {
    return hasPool ? 'min-w-[122px] @min-[400px]:min-w-[162px]' : 'min-w-[122px]'
  }
  if (hasCaption && hasPool) {
    return 'min-w-[74px] @min-[340px]:min-w-[122px] @min-[400px]:min-w-[162px]'
  }
  if (hasCaption) {
    return 'min-w-[74px] @min-[340px]:min-w-[122px]'
  }
  if (hasPool) {
    return 'min-w-[74px] @min-[400px]:min-w-[114px]'
  }
  return 'min-w-[74px]'
}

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
      className={cn(CAPTION_SLOT_CLASS, 'max-w-24')}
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
    const balance = formatPrepaidBalanceSummary(p.prepaidBalance)
    return (
      <span
        data-usage-balance
        title={balance}
        // Why shrink: several currencies can outgrow the summary floor the row budget assumes.
        className={cn(
          'ml-auto min-w-0 shrink truncate text-right text-[12px] font-medium tabular-nums text-foreground',
          className
        )}
      >
        {balance}
      </span>
    )
  }
  if (!headline) {
    // Why: a Fable/MCP-only reading is still a reading; show it where the value goes, at any level.
    const only = getTopScopedSection(p, t)
    return (
      <span className={cn('ml-auto flex shrink-0 items-center gap-2', className)}>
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
  const poolLabel = formatSummaryPoolGroupLabel(p, headline.window)
  const scoped = urgentScopedFlagSection(p, t)
  const showScoped = scoped !== null
  const resetsAt = validResetAt(headline.window.resetsAt)
  const resetLabel =
    resetsAt === null
      ? null
      : (formatLocalizedResetDuration(resetsAt, now, intlLocale) ??
        t('auto.components.status.bar.InlineUsageBars.now', 'now'))
  const resetCaption =
    resetsAt === null ? null : formatResetsInCaption(resetsAt, now, intlLocale, t)
  const hasCaption = (showScoped && scoped !== null) || resetLabel !== null
  return (
    <span
      data-usage-summary=""
      className={cn(
        'ml-auto flex shrink items-center gap-2',
        summaryFloorClass(hasCaption, Boolean(poolLabel), showScoped),
        className
      )}
    >
      {poolLabel ? (
        <span
          data-usage-pool=""
          // Why shrink-[4]: the pool name yields before the reset caption beside it.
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
          aria-label={resetCaption ?? undefined}
          title={resetCaption ?? undefined}
          className={cn(CAPTION_SLOT_CLASS, OPTIONAL_CAPTION_CLASS, 'max-w-20')}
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
