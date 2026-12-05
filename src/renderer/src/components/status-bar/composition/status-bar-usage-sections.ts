import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AntigravityUsageMetric } from '../../../../../shared/agent-usage/display/antigravity-usage-metric'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { isCursorUsageBucket } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { COPILOT_AIC_BUCKET_NAME } from '../../../../../shared/agent-usage/rate-limits/copilot-usage-buckets'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { formatRateLimitWindowChipLabel } from '../../../../../shared/agent-usage/rate-limits/rate-limit-window-label'
import { getUsageHeadlineSection, isScopedUsageWindow } from '../usage/usage-headline-sections'

export type StatusBarUsageSection = {
  key: string
  window: RateLimitWindow
  label: string
  labelFirst?: boolean
}

const STATUS_BAR_BUCKET_NAMES = new Set(['Flash', 'Pro', '1.5 Pro'])

function getHeadlineSections(
  p: ProviderRateLimits,
  t: Translate,
  antigravityUsageMetric: AntigravityUsageMetric
): StatusBarUsageSection[] {
  // Why 'all': the status bar keeps its original headline, Fable included.
  const headline = getUsageHeadlineSection(p, t, 'all', antigravityUsageMetric)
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
      label: isTimeWindow && p.provider !== 'antigravity' ? '' : headline.label,
      labelFirst: isNamedBucket
    }
  ]
}

export function getStatusBarUsageSections(
  p: ProviderRateLimits | null,
  mode: StatusBarUsageMode,
  antigravityUsageMetric: AntigravityUsageMetric,
  t: Translate = translate
): StatusBarUsageSection[] {
  if (!p || p.status === 'idle' || p.status === 'unavailable') {
    return []
  }
  if (mode === 'compact') {
    return getHeadlineSections(p, t, antigravityUsageMetric)
  }
  if (p.buckets?.length) {
    // Antigravity pool names vary by account tier; Gemini's experimental pools stay hidden.
    const buckets = p.buckets.filter(
      (bucket) =>
        p.provider === 'antigravity' ||
        STATUS_BAR_BUCKET_NAMES.has(bucket.name) ||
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
    // Why: Copilot Free has no AIC bucket, so show its Chat/Completions headline, not an unlabeled bar.
    return fallback
      ? [{ key: 'fallback', window: fallback, label: formatRateLimitWindowChipLabel(fallback) }]
      : getHeadlineSections(p, t, antigravityUsageMetric)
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
