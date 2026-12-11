import React from 'react'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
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
