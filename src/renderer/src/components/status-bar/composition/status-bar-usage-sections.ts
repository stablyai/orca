import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { isCursorUsageBucket } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { COPILOT_AIC_BUCKET_NAME } from '../../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { validResetAt } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { formatWindowLabel } from '../../../../../shared/agent-usage/rate-limits/rate-limit-window-label'
import { formatCompactResetDuration } from '../usage/rate-limit-window-localized-label'
import { getUsageHeadlineSection, isScopedUsageWindow } from '../usage/usage-headline-sections'
import { isGroupedUsagePool } from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { clampUsedPercent } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { USAGE_WARNING_PERCENT } from '../usage/usage-health-tone'
import { getBlockingUsageWindow } from '../../../../../shared/agent-usage/display/blocked-usage-window'

export type StatusBarUsageSection = {
  key: string
  window: RateLimitWindow
  label: string
  labelFirst?: boolean
}

const STATUS_BAR_BUCKET_NAMES = new Set(['Flash', 'Pro', '1.5 Pro'])

function getHeadlineSections(p: ProviderRateLimits, t: Translate): StatusBarUsageSection[] {
  // Why 'all': the status bar keeps Claude Fable in its headline, while Cursor/Copilot/Antigravity still pick their primary pool.
  const headline = getUsageHeadlineSection(p, t, 'all')
  if (!headline) {
    return []
  }
  // Why: named pools read "Cursor Models 64%" in Detailed, so Compact keeps that order.
  const isNamedBucket = p.buckets?.some((bucket) => bucket === headline.window) ?? false
  // Why: Compact shows the percent only; names (Fable, pools) stay, reset countdowns live in the tooltip.
  const isTimeWindow =
    !isNamedBucket &&
    !isScopedUsageWindow(p, headline.window) &&
    [p.session, p.weekly, p.monthly].includes(headline.window)
  return [
    {
      key: 'headline',
      ...headline,
      label: isTimeWindow ? '' : headline.label,
      labelFirst: isNamedBucket
    }
  ]
}

function formatSectionWindowLabel(window: RateLimitWindow, t: Translate, now: number): string {
  const resetsAt = validResetAt(window.resetsAt)
  return resetsAt == null
    ? formatWindowLabel(window.windowMinutes)
    : formatCompactResetDuration(resetsAt - now, t)
}

function getRenderedStatusBarBuckets(
  p: ProviderRateLimits
): NonNullable<ProviderRateLimits['buckets']> {
  if (!p.buckets?.length) {
    return []
  }
  // Antigravity pool names vary by account tier; Gemini's experimental pools stay hidden.
  return p.buckets.filter(
    (bucket) =>
      p.provider === 'antigravity' ||
      STATUS_BAR_BUCKET_NAMES.has(bucket.name) ||
      isCursorUsageBucket(bucket.name) ||
      (p.provider === 'copilot' && bucket.name === COPILOT_AIC_BUCKET_NAME)
  )
}

/** Reset timestamps whose countdown text is actually rendered inline by this chip in verbose mode. */
export function getStatusBarCountdownResetTimestamps(
  p: ProviderRateLimits | null,
  mode: StatusBarUsageMode
): (number | null | undefined)[] {
  if (!p || mode !== 'verbose' || p.status === 'idle' || p.status === 'unavailable') {
    return []
  }
  if (p.buckets?.length) {
    const buckets = getRenderedStatusBarBuckets(p)
    if (buckets.length > 0) {
      return buckets
        .filter(
          (bucket) =>
            isGroupedUsagePool(bucket) &&
            clampUsedPercent(bucket.usedPercent) >= USAGE_WARNING_PERCENT
        )
        .map((bucket) => bucket.resetsAt)
    }
    const fallback = p.session ?? p.monthly ?? p.weekly
    return fallback ? [fallback.resetsAt] : []
  }
  return [
    p.session?.resetsAt,
    p.weekly?.resetsAt,
    !p.session && !p.weekly ? p.monthly?.resetsAt : null
  ]
}

export function getStatusBarUsageSections(
  p: ProviderRateLimits | null,
  mode: StatusBarUsageMode,
  t: Translate = translate,
  now: number = Date.now()
): StatusBarUsageSection[] {
  if (!p || p.status === 'idle' || p.status === 'unavailable') {
    return []
  }
  if (mode === 'compact') {
    return getHeadlineSections(p, t)
  }
  if (p.buckets?.length) {
    const buckets = getRenderedStatusBarBuckets(p)
    if (buckets.length > 0) {
      return buckets.map((bucket) => ({
        key: bucket.name,
        window: bucket,
        label: bucket.name,
        labelFirst: true
      }))
    }
    const fallback = p.session ?? p.monthly ?? p.weekly
    // Why: Copilot Free has no AIC bucket, so show its Chat/Completions headline, not an unlabeled bar.
    return fallback
      ? [{ key: 'fallback', window: fallback, label: formatSectionWindowLabel(fallback, t, now) }]
      : getHeadlineSections(p, t)
  }
  const primaryMonthly = !p.session && !p.weekly ? p.monthly : null
  // Why: a spent window blocks its stacked siblings, so "0% 5h · 100% wk" collapses to the one reset that matters.
  const blocking = getBlockingUsageWindow([p.session, p.weekly, primaryMonthly])
  if (blocking) {
    return [
      { key: 'blocked', window: blocking, label: formatSectionWindowLabel(blocking, t, now) },
      p.fableWeekly
        ? {
            key: 'fableWeekly',
            window: p.fableWeekly,
            label: t('auto.components.status.bar.StatusBar.a79c64f87e', 'Fable')
          }
        : null
    ].filter((section) => section !== null)
  }
  return [
    p.session
      ? { key: 'session', window: p.session, label: formatSectionWindowLabel(p.session, t, now) }
      : null,
    p.weekly
      ? { key: 'weekly', window: p.weekly, label: formatSectionWindowLabel(p.weekly, t, now) }
      : null,
    p.fableWeekly
      ? {
          key: 'fableWeekly',
          window: p.fableWeekly,
          label: t('auto.components.status.bar.StatusBar.a79c64f87e', 'Fable')
        }
      : null,
    // Monthly-only providers keep their limit inline; other plans show it in the details.
    p.monthly && !p.session && !p.weekly
      ? { key: 'monthly', window: p.monthly, label: formatSectionWindowLabel(p.monthly, t, now) }
      : null
  ].filter((section) => section !== null)
}
