import { translate } from '@/i18n/i18n'
import { isPluginUsageProvider, type UsageRosterProvider } from './plugin-usage-roster-provider'
import type { Translate } from '@/i18n/use-translate'
import { formatCursorUsageBucketLabel } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import {
  formatRateLimitWindowChipLabel,
  formatWindowLabel
} from './rate-limit-window-localized-label'
import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { clampUsedPercent } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  formatPoolGroupLabel,
  formatPoolLabel,
  formatPoolWindowName,
  isGroupedUsagePool,
  type GroupedUsagePool,
  type PoolGroupLabelContext,
  type PoolGroupLabelIndex
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { WEEKLY_WINDOW_MINUTES } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { USAGE_WARNING_PERCENT } from './usage-health-tone'
import { validResetAt } from './usage-reset-caption'

function formatShortPoolWindowName(bucket: RateLimitBucket, t: Translate = translate): string {
  return formatPoolWindowName(bucket, (minutes) =>
    minutes === WEEKLY_WINDOW_MINUTES
      ? t('auto.components.status.bar.StatusBar.5c938d39ac', 'wk')
      : formatWindowLabel(minutes)
  )
}

export function formatSummaryPoolGroupLabel(
  p: ProviderRateLimits,
  window: RateLimitWindow
): string | null {
  return isGroupedUsagePool(window) ? formatPoolGroupLabel(window.group, p.buckets ?? []) : null
}

export function formatPoolRosterLabel(
  bucket: GroupedUsagePool,
  context: PoolGroupLabelContext,
  t: Translate = translate
): string {
  return `${formatPoolGroupLabel(bucket.group, context)} ${formatShortPoolWindowName(bucket, t)}`.trim()
}

export function formatPoolCardLabel(
  bucket: GroupedUsagePool,
  context: PoolGroupLabelContext,
  t: Translate = translate
): string {
  return formatPoolLabel(bucket, context, (minutes) =>
    minutes === WEEKLY_WINDOW_MINUTES
      ? t('auto.components.status.bar.tooltip.252c096536', 'Weekly')
      : formatWindowLabel(minutes)
  )
}

export function formatPoolWindowLabel(bucket: RateLimitBucket, t: Translate, now?: number): string {
  const label = formatShortPoolWindowName(bucket, t)
  // Show the reset once the pool turns yellow, by consumption whatever the % display.
  if (
    clampUsedPercent(bucket.usedPercent) >= USAGE_WARNING_PERCENT &&
    validResetAt(bucket.resetsAt) != null
  ) {
    const countdown = formatRateLimitWindowChipLabel(bucket, now, t)
    return label ? `${label} (${countdown})` : countdown
  }
  return label
}

export function formatPoolShortLabel(
  bucket: RateLimitBucket,
  context: PoolGroupLabelContext,
  now?: number,
  t: Translate = translate
): string {
  if (!bucket.group) {
    return formatCursorUsageBucketLabel(bucket.name, t)
  }
  return `${formatPoolGroupLabel(bucket.group, context)} ${formatPoolWindowLabel(bucket, t, now)}`.trim()
}

export function formatStatusBarSectionLabel(
  p: UsageRosterProvider,
  section: { label: string; window: RateLimitWindow },
  now?: number,
  t: Translate = translate,
  poolLabels?: PoolGroupLabelIndex
): string {
  if (isPluginUsageProvider(p)) {
    if (section.window.resetsAt === null) {
      return section.label
    }
    const countdown = formatRateLimitWindowChipLabel(section.window, now)
    return p.accounts.length > 1 ? `${section.label} · ${countdown}` : countdown
  }
  return isGroupedUsagePool(section.window)
    ? formatPoolShortLabel(section.window, poolLabels ?? p.buckets ?? [], now, t)
    : formatCursorUsageBucketLabel(section.label, t)
}
