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
import {
  type WeeklyUsageSection,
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

function formatSectionWindowLabel(window: RateLimitWindow, t: Translate): string {
  const resetsAt = validResetAt(window.resetsAt)
  return resetsAt == null
    ? formatWindowLabel(window.windowMinutes)
    : formatCompactResetDuration(resetsAt - Date.now(), t)
}

export function getStatusBarUsageSections(
  p: ProviderRateLimits | null,
  mode: StatusBarUsageMode,
  t: Translate = translate,
  weekly: WeeklyUsageSection | null = null
): StatusBarUsageSection[] {
  if (!p || p.status === 'idle' || p.status === 'unavailable') {
    return []
  }
  if (weekly) {
    return [{ key: 'weekly', ...weekly, labelFirst: weekly.scoped }]
  }
  if (mode === 'compact') {
    return getHeadlineSections(p, t)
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
      ? [{ key: 'fallback', window: fallback, label: formatSectionWindowLabel(fallback, t) }]
      : getHeadlineSections(p, t)
  }
  return [
    p.session
      ? { key: 'session', window: p.session, label: formatSectionWindowLabel(p.session, t) }
      : null,
    p.weekly
      ? { key: 'weekly', window: p.weekly, label: formatSectionWindowLabel(p.weekly, t) }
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
      ? { key: 'monthly', window: p.monthly, label: formatSectionWindowLabel(p.monthly, t) }
      : null
  ].filter((section) => section !== null)
}
