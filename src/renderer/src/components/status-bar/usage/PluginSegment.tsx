import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { ProviderSegmentProps } from './StatusBarProviderSegment'
import { PluginUsageIcon } from './PluginUsageIcon'
import { WindowLabel } from './WindowLabel'
import {
  pluginHeadline,
  pluginUsageStatus,
  usageRosterProviderName,
  type PluginUsageRosterProvider
} from './plugin-usage-roster-provider'
import { UsageErrorAlert } from './UsageErrorAlert'
import { UsageBar } from './usage-meter'
import { formatStatusBarSectionLabel } from './usage-pool-label'
import { useResetCountdownClock } from './useResetCountdownClock'

// Hidden copies have no ticking clock. Reserve both units even at exact day or hour boundaries.
function measurementTime(reset: number | null, now: number): number {
  if (reset === null || reset <= now) {
    return now
  }
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  const remaining = reset - now
  if (remaining >= 2 * day) {
    return reset - (Math.floor(remaining / day) * day + 23 * hour)
  }
  return reset - (remaining >= hour ? 23 * hour + 59 * minute : 59 * minute)
}

export function PluginSegment({
  p,
  compact,
  display,
  mode = 'verbose',
  barMode = mode,
  hostLabel,
  countdownActive = true,
  measuring
}: ProviderSegmentProps & { p: PluginUsageRosterProvider }): React.JSX.Element {
  const t = useTranslate()
  const top = pluginHeadline(p)
  const windows = mode === 'compact' && top ? [top] : p.windows
  const now = useResetCountdownClock(
    windows.map((w) => w.resetsAt),
    countdownActive && !measuring && mode !== 'compact'
  )
  const status = pluginUsageStatus(p, t)
  const title = measuring
    ? undefined
    : [usageRosterProviderName(p, t), mode === 'compact' && top?.rosterLabel, status, hostLabel]
        .filter(Boolean)
        .join('\n')
  return (
    <span className="inline-flex items-center gap-1.5" title={title}>
      <PluginUsageIcon src={p.pluginIconSrc} size={12} />
      {top && !compact && mode === 'verbose' ? (
        <UsageBar
          usedPercent={top.usedPercent}
          display={display}
          trackClassName="bg-foreground/20"
          className="h-[6px] w-[48px] shrink-0 *:bg-muted-foreground"
        />
      ) : null}
      {windows.map((w, index) => (
        <React.Fragment key={w.key}>
          {index > 0 ? <span className="text-muted-foreground">·</span> : null}
          {w.estimated && <span>≈</span>}
          <WindowLabel
            w={w}
            label={formatStatusBarSectionLabel(
              p,
              { label: w.rosterLabel, window: w },
              measuring ? measurementTime(w.resetsAt, now) : now,
              t
            )}
            display={display}
            showLabel={mode !== 'compact' && !compact}
            compact={barMode === 'compact'}
          />
        </React.Fragment>
      ))}
      {p.status === 'error' && status ? (
        <UsageErrorAlert label={status} />
      ) : !top ? (
        <span className="text-muted-foreground">--</span>
      ) : null}
    </span>
  )
}
