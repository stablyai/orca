import React from 'react'
import { AlertTriangle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import type { UsageSection } from './usage-headline-sections'
import { UsageBar, UsageValue } from './usage-meter'

export function DetailMetric({
  section,
  label,
  display,
  title
}: {
  section: UsageSection
  label: string
  display: UsagePercentageDisplay
  title?: string
}): React.JSX.Element {
  return (
    <span
      data-usage-window={section.label}
      title={title}
      className="flex shrink-0 items-center gap-1.5"
    >
      <span className="text-[10px] text-muted-foreground">{label}</span>
      <UsageBar
        usedPercent={section.window.usedPercent}
        display={display}
        className="h-[5px] w-7"
      />
      <UsageValue
        usedPercent={section.window.usedPercent}
        display={display}
        className="text-[11px]"
      />
    </span>
  )
}

export function AntigravityOwnRiskBadge({ mode }: { mode: StatusBarUsageMode }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      data-antigravity-own-risk-badge=""
      title={t(
        'antigravity.usage.ownRiskTooltip',
        'Enabled at your own risk. Click for details or to turn off.'
      )}
      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-status-warning-border bg-status-warning-background px-1.5 py-0.5 text-[10px] font-medium leading-none text-status-warning-text"
    >
      <AlertTriangle aria-hidden="true" className="size-2.5 shrink-0" />
      {mode === 'compact' ? null : t('antigravity.usage.ownRiskShort', 'Own risk')}
    </span>
  )
}
