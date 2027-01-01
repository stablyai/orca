import React from 'react'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import type { UsageSection } from './usage-headline-sections'
import { UsageBar, UsageValue } from './usage-meter'
import { UsageReadingTooltip } from './UsageReadingTooltip'

export function DetailMetric({
  section,
  label,
  display,
  read,
  showUnit,
  blocked = false
}: {
  section: UsageSection
  label: string
  display: UsagePercentageDisplay
  read: () => string
  blocked?: boolean
  showUnit?: boolean
}): React.JSX.Element {
  const line = (
    <span
      data-usage-window={section.label}
      className={`flex shrink-0 items-center gap-1.5 ${blocked ? 'opacity-50' : ''}`}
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
        showUnit={showUnit}
        className="text-[11px]"
      />
    </span>
  )
  return <UsageReadingTooltip read={read}>{line}</UsageReadingTooltip>
}
