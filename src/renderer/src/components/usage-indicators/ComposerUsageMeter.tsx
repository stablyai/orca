import React from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { getDisplayedUsagePercentage } from '../../../../shared/agent-usage/display/usage-percentage-display'
import {
  usagePaceMarkerPercent,
  usageProviderForAgent,
  usageWindowPaceBand
} from '../../../../shared/agent-usage/display/usage-pace'
import { getProviderDisplayName } from '../../../../shared/agent-usage/display/usage-provider-windows'
import { UsageIndicatorMenu } from './UsageIndicatorMenu'
import {
  USAGE_PACE_BAND_BG_CLASS,
  USAGE_PACE_BAND_TEXT_CLASS,
  usageIndicatorAccessibleLabel,
  usageResetLabel,
  usageWindowLengthLabel
} from './usage-indicator-labels'
import { useUsageIndicatorProviders } from './use-usage-indicator-providers'

/** The chat agent's plan usage on one line, reset · bar with the even-pace tick · percent, like the phone's composer meter. */
export function ComposerUsageMeter({
  agent
}: {
  agent: string | null | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const state = useUsageIndicatorProviders({ followMachinePick: false })
  const provider = usageProviderForAgent(agent)
  const reading = provider ? state.readings.find((entry) => entry.provider === provider) : undefined
  if (!reading) {
    return null
  }
  const { window } = reading
  const shown = getDisplayedUsagePercentage(window.usedPercent, state.display)
  const band = usageWindowPaceBand(window, state.now, state.thresholds)
  const marker = usagePaceMarkerPercent(window, state.now, state.display)
  const resets = usageResetLabel(window, state.now, t)
  const windowLabel = usageWindowLengthLabel(window, t)
  const chipLabel = resets ?? windowLabel
  const label = usageIndicatorAccessibleLabel({
    provider: getProviderDisplayName(reading.provider),
    windowLabel,
    percent: shown,
    resets,
    display: state.display,
    t
  })
  return (
    <UsageIndicatorMenu side="top" align="end" followFocusedOwner>
      <button
        type="button"
        aria-label={label}
        title={label}
        data-composer-usage-meter={reading.provider}
        className="inline-flex h-6 items-center gap-1.5 rounded-md px-1.5 text-2xs text-muted-foreground tabular-nums outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent"
      >
        <span aria-hidden>{chipLabel}</span>
        <span aria-hidden className="relative flex h-3 w-14 items-center">
          <span className="block h-1.5 w-full overflow-hidden rounded-full bg-muted-foreground/20">
            <span
              className={cn('block h-full rounded-full', USAGE_PACE_BAND_BG_CLASS[band])}
              style={{ width: `${shown}%` }}
            />
          </span>
          {marker !== null ? (
            <span
              className="absolute top-0 h-3 w-px -translate-x-1/2 rounded-full bg-muted-foreground"
              style={{ left: `${marker}%` }}
            />
          ) : null}
        </span>
        <span
          aria-hidden
          className={cn(
            'font-semibold',
            shown === 0 && window.usedPercent >= 100
              ? USAGE_PACE_BAND_TEXT_CLASS[band]
              : 'text-foreground'
          )}
        >
          {shown}%
        </span>
      </button>
    </UsageIndicatorMenu>
  )
}
