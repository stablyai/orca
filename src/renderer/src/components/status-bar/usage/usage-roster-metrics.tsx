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
  reset,
  blocked = false
}: {
  section: UsageSection
  label: string
  display: UsagePercentageDisplay
  read: () => string
  reset?: string | null
  blocked?: boolean
}): React.JSX.Element {
  const line = (
    <span
      data-usage-window={section.label}
      className={`flex min-w-[min(6.25rem,100%)] flex-col gap-0.5 ${blocked ? 'opacity-50' : ''}`}
    >
      <span className="flex items-center gap-1.5">
        <span className="min-w-0 truncate text-[10px] text-muted-foreground">{label}</span>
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
      {reset ? (
        <span data-usage-reset className="text-[10px] tabular-nums text-muted-foreground">
          {reset}
        </span>
      ) : null}
    </span>
  )
  return <UsageReadingTooltip read={read}>{line}</UsageReadingTooltip>
}
