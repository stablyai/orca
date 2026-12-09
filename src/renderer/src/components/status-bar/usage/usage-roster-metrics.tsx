import React from 'react'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { UsageSection } from './usage-headline-sections'
import { getUsagePacePercentage, UsageBar, UsageValue } from './usage-meter'

export function DetailMetric({
  section,
  label,
  display,
  now,
  title
}: {
  section: UsageSection
  label: string
  display: UsagePercentageDisplay
  now?: number
  title?: string
}): React.JSX.Element {
  const pacePercent =
    now !== undefined ? getUsagePacePercentage(section.window, display, now) : null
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
        pacePercent={pacePercent}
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
