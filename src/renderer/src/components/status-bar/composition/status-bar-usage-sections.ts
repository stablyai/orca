import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { isCursorUsageBucket } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { COPILOT_AIC_BUCKET_NAME } from '../../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { formatRateLimitWindowChipLabel } from '../../../../../shared/agent-usage/rate-limits/rate-limit-window-label'
import {
  getWeeklyHeadlineSection,
  getUsageHeadlineSection,
  isScopedUsageWindow
} from '../usage/usage-headline-sections'

export type StatusBarUsageSection = {
  key: string
  window: RateLimitWindow
  label: string
  scoped?: boolean
  labelFirst?: boolean
}

export function getStatusBarUsageSections(
  p: ProviderRateLimits | null,
  mode: StatusBarUsageMode,
  t: Translate = translate,
  weeklyOnly = false
): StatusBarUsageSection[] {
  if (!p || p.status === 'idle' || p.status === 'unavailable') {
    return []
  }
  if (weeklyOnly) {
    const weekly = getWeeklyHeadlineSection(p, t)
    return weekly ? [{ key: 'weekly', ...weekly, labelFirst: weekly.scoped }] : []
  }
  if (mode === 'compact') {
    // Why 'all': the status bar keeps its original headline, Fable included.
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
  if (p.buckets?.length) {
    // Antigravity pool names vary by account tier.
    const buckets = p.buckets.filter(
      (bucket) =>
        p.provider === 'antigravity' ||
        isCursorUsageBucket(bucket.name) ||
        (p.provider === 'copilot' && bucket.name === COPILOT_AIC_BUCKET_NAME)
    )
    if (buckets.length > 0) {
      return buckets.map((bucket) => ({
        key: bucket.name,
        window: bucket,
        label: bucket.name,
        labelFirst: true
      }))
    }
    const fallback = p.session ?? p.monthly ?? p.weekly
    return fallback
      ? [{ key: 'fallback', window: fallback, label: formatRateLimitWindowChipLabel(fallback) }]
      : []
  }
  return [
    p.session
      ? { key: 'session', window: p.session, label: formatRateLimitWindowChipLabel(p.session) }
      : null,
    p.weekly
      ? { key: 'weekly', window: p.weekly, label: formatRateLimitWindowChipLabel(p.weekly) }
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
      ? { key: 'monthly', window: p.monthly, label: formatRateLimitWindowChipLabel(p.monthly) }
      : null
  ].filter((section) => section !== null)
}
