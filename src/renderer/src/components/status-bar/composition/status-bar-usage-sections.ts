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
import { getUsageHeadlineSection, isScopedUsageWindow } from '../usage/usage-headline-sections'
import { isGroupedUsagePool } from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { WEEKLY_WINDOW_MINUTES } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { formatWindowLabel } from '../usage/rate-limit-window-localized-label'
import { formatPoolCardLabel } from '../usage/usage-pool-label'

export type StatusBarUsageSection = {
  key: string
  window: RateLimitWindow
  label: string
  compactUnit?: 'H' | 'W' | 'M'
  icon?: 'gemini'
  labelFirst?: boolean
}

const STATUS_BAR_BUCKET_NAMES = new Set(['Flash', 'Pro', '1.5 Pro'])

function compactWindowUnit(
  p: ProviderRateLimits,
  window: RateLimitWindow
): StatusBarUsageSection['compactUnit'] {
  if (
    window === p.monthly ||
    window.windowMinutes === 43_200 ||
    (p.provider === 'cursor' &&
      window.windowMinutes >= 28 * 1440 &&
      window.windowMinutes <= 31 * 1440)
  ) {
    return 'M'
  }
  if (window.windowMinutes === WEEKLY_WINDOW_MINUTES) {
    return 'W'
  }
  return window.windowMinutes === 300 ? 'H' : undefined
}

function getHeadlineSections(p: ProviderRateLimits, t: Translate): StatusBarUsageSection[] {
  const headline = getUsageHeadlineSection(p, t, 'primary') ?? getUsageHeadlineSection(p, t, 'all')
  if (!headline) {
    return []
  }
  const selected = headline.window
  const geminiGroup =
    p.provider === 'antigravity' &&
    isGroupedUsagePool(selected) &&
    (/^gemini(?: models)?$/i.test(selected.group) || selected.id?.startsWith('gemini-'))
      ? selected.group
      : undefined
  const windows = geminiGroup
    ? (p.buckets?.filter((bucket) => bucket.group === geminiGroup) ?? [])
    : p.provider === 'gemini' && !p.buckets?.length
      ? [p.monthly, p.weekly, p.session].filter((w): w is RateLimitWindow => w != null)
      : [selected]
  const named = p.buckets?.some((bucket) => bucket === selected) ?? false
  if (compactWindowUnit(p, selected) && !isScopedUsageWindow(p, selected)) {
    return windows
      .sort((a, b) => b.windowMinutes - a.windowMinutes)
      .flatMap((window, index) => {
        const compactUnit = compactWindowUnit(p, window)
        if (!compactUnit) {
          return []
        }
        const period =
          compactUnit === 'M'
            ? t('auto.components.status.bar.tooltip.7f7f208060', 'Monthly')
            : formatWindowLabel(window.windowMinutes)
        const label = isGroupedUsagePool(window)
          ? formatPoolCardLabel(window, p.buckets ?? [], t)
          : named
            ? `${headline.label} · ${period}`
            : period
        return [
          {
            key: `window-${index}`,
            window,
            label,
            compactUnit,
            icon: geminiGroup ? ('gemini' as const) : undefined
          }
        ]
      })
  }
  const isTimeWindow =
    !named &&
    !isScopedUsageWindow(p, selected) &&
    [p.session, p.weekly, p.monthly].includes(selected)
  return [
    {
      key: 'headline',
      ...headline,
      label: isTimeWindow ? '' : headline.label,
      labelFirst: named
    }
  ]
}

export function getStatusBarUsageSections(
  p: ProviderRateLimits | null,
  mode: StatusBarUsageMode,
  t: Translate = translate
): StatusBarUsageSection[] {
  if (!p || p.status === 'idle' || p.status === 'unavailable') {
    return []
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
      ? [{ key: 'fallback', window: fallback, label: formatRateLimitWindowChipLabel(fallback) }]
      : getHeadlineSections(p, t)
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
