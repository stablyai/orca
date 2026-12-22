import React from 'react'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { UsageSection } from './usage-headline-sections'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatResetAtCaption } from './usage-reset-caption'
import { UsageBar, UsageValue } from './usage-meter'

export function DetailMetric({
  section,
  label,
  display,
  title,
  blocked = false
}: {
  section: UsageSection
  label: string
  display: UsagePercentageDisplay
  title?: string
  blocked?: boolean
}): React.JSX.Element {
  return (
    <span
      data-usage-window={section.label}
      title={title}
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
        className="text-[11px]"
      />
    </span>
  )
}

/** "5h Reset at 3:40 PM", where the numbers were. */
export function LastResetMetric({
  section,
  now
}: {
  section: UsageSection
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <span data-usage-window={section.label} className="flex shrink-0 items-center gap-1.5">
      <span className="text-[10px] text-muted-foreground">{section.label}</span>
      <span className="text-[11px]">
        {formatResetAtCaption(section.window, now, intlLocale, t)}
      </span>
    </span>
  )
}
