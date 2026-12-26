import React from 'react'
import { isPluginUsageProvider, type UsageRosterProvider } from './plugin-usage-roster-provider'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getStatusBarUsageSections } from '../composition/status-bar-usage-sections'

export function usageChipShowsPercentage(
  p: UsageRosterProvider | null,
  mode: StatusBarUsageMode,
  t?: Translate
): boolean {
  if (p && isPluginUsageProvider(p)) {
    return p.windows.length > 0
  }
  return getStatusBarUsageSections(p, mode, t).length > 0
}

export function UsageUnitLabel({
  display
}: {
  display: UsagePercentageDisplay
}): React.JSX.Element {
  const t = useTranslate()
  const label =
    display === 'used'
      ? t('auto.components.status.bar.usageUnitLabel.used', 'Used')
      : t('auto.components.status.bar.usageUnitLabel.remaining', 'Remaining')
  return <span className="text-[11px] text-muted-foreground">{label}</span>
}
