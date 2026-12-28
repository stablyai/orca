import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  listStatusBarUsageWindowOptions,
  type StatusBarUsageWindowOption
} from '../../../../../shared/status-bar/status-bar-usage-window-preference'
import type { Translate } from '@/i18n/use-translate'
import { isGroupedUsagePool } from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { formatWindowLabel } from '../../../../../shared/agent-usage/rate-limits/rate-limit-window-label'
import { getWindowSections } from './provider-usage-labels'
import { formatPoolCardLabel } from './usage-pool-label'

export function getUsageWindowPreferenceLabels(
  t: Translate,
  session?: RateLimitWindow | null
): {
  auto: string
  session: string
  weekly: string
  fableWeekly: string
  monthly: string
} {
  return {
    auto: t('auto.components.status.bar.UsageWindowSelector.auto', 'Auto'),
    session:
      session && session.windowMinutes > 0
        ? formatWindowLabel(session.windowMinutes)
        : t('auto.components.status.bar.UsageWindowSelector.session', '5h window'),
    weekly: t('auto.components.status.bar.UsageWindowSelector.weekly', 'Weekly window'),
    fableWeekly: t('auto.components.status.bar.StatusBar.a79c64f87e', 'Fable'),
    monthly: t('auto.components.status.bar.tooltip.7f7f208060', 'Monthly')
  }
}

function bucketPickerLabel(
  p: ProviderRateLimits,
  labelsByWindow: ReadonlyMap<RateLimitWindow, string>,
  t: Translate,
  bucket: { name: string; group?: string }
): string {
  const window = p.buckets?.find(
    (entry) => entry.name === bucket.name && entry.group === bucket.group
  )
  if (window && isGroupedUsagePool(window)) {
    return formatPoolCardLabel(window, p.buckets ?? [], t) || window.name
  }
  return (window && labelsByWindow.get(window)) || bucket.name
}

export function buildUsageWindowOptions(
  p: ProviderRateLimits | null | undefined,
  t: Translate,
  currentPreference?: string
): StatusBarUsageWindowOption[] {
  const labelsByWindow = new Map<RateLimitWindow, string>()
  if (p) {
    for (const section of getWindowSections(p, t)) {
      if (section.window) {
        labelsByWindow.set(section.window, section.label)
      }
    }
  }
  return listStatusBarUsageWindowOptions(
    p,
    getUsageWindowPreferenceLabels(t, p?.session),
    currentPreference,
    (bucket) => (p ? bucketPickerLabel(p, labelsByWindow, t, bucket) : bucket.name)
  )
}
