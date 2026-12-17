import React from 'react'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { evaluateUsagePace, formatUsagePaceDelta } from '@/lib/usage-pace'
import type { UsageSection } from './usage-headline-sections'
import { UsageBar, UsageValue } from './usage-meter'

export function DetailMetric({
  section,
  label,
  display,
  now,
  title,
  blocked = false
}: {
  section: UsageSection
  label: string
  display: UsagePercentageDisplay
  now?: number
  title?: string
  blocked?: boolean
}): React.JSX.Element {
  const pace = evaluateUsagePace(section.window, now)
  const deltaLabel = blocked ? null : formatUsagePaceDelta(pace.surplusDelta)
  const fullTitle = [title, deltaLabel ? `Pace ${deltaLabel}` : null].filter(Boolean).join(' · ')
  return (
    <span
      data-usage-window={section.label}
      title={fullTitle || undefined}
      className={`flex shrink-0 items-center gap-1.5 ${blocked ? 'opacity-50' : ''}`}
    >
      <span className="text-[10px] text-muted-foreground">{label}</span>
      <UsageBar
        usedPercent={section.window.usedPercent}
        display={display}
        tone={blocked ? 'plain' : 'pace'}
        window={section.window}
        now={now}
        className="h-[6px] w-10"
      />
      <UsageValue
        usedPercent={section.window.usedPercent}
        display={display}
        window={blocked ? undefined : section.window}
        now={now}
        className="text-[11px]"
      />
    </span>
  )
}
