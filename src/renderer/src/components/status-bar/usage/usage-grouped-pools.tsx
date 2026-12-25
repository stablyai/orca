import React from 'react'
import type { RateLimitBucket } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  clampUsedPercent,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  createPoolGroupLabelIndex,
  formatPoolGroupLabel,
  type GroupedUsagePool
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { compareUsageWindows } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { StatusBarUsageLimit } from './StatusBarUsageLimit'
import { USAGE_WARNING_PERCENT } from './usage-health-tone'
import { formatShortPoolWindowName } from './usage-pool-label'
import { useTranslate } from '../../../i18n/use-translate'

// Why not `name`: it repeats when agy omits bucket names, so key by length and its occurrence count.
function keyedWindows(
  buckets: readonly RateLimitBucket[]
): { bucket: RateLimitBucket; key: string }[] {
  const seen = new Map<number, number>()
  return [...buckets].sort(compareUsageWindows).map((bucket) => {
    const occurrence = seen.get(bucket.windowMinutes) ?? 0
    seen.set(bucket.windowMinutes, occurrence + 1)
    return { bucket, key: `${bucket.windowMinutes}:${occurrence}` }
  })
}

/** Render named model pools with one bar per window as flex children of the usage segment. */
export function GroupedPoolUsage({
  visibleBuckets,
  allBuckets,
  display,
  narrow,
  now
}: {
  visibleBuckets: readonly GroupedUsagePool[]
  allBuckets: readonly RateLimitBucket[]
  display: UsagePercentageDisplay
  narrow: boolean
  now?: number
}): React.JSX.Element {
  const t = useTranslate()
  const poolLabels = createPoolGroupLabelIndex(allBuckets)
  const groups = new Map<string, RateLimitBucket[]>()
  for (const bucket of visibleBuckets) {
    const buckets = groups.get(bucket.group) ?? []
    buckets.push(bucket)
    groups.set(bucket.group, buckets)
  }
  return (
    <>
      {[...groups].map(([group, buckets], groupIndex) => {
        const windows = keyedWindows(buckets)
        return (
          <React.Fragment key={group}>
            {groupIndex > 0 ? (
              <span aria-hidden="true" className="h-3 w-px shrink-0 bg-border" />
            ) : null}
            <span className="max-w-[120px] truncate" title={group}>
              {formatPoolGroupLabel(group, poolLabels)}
            </span>
            <span className="inline-flex items-center gap-3.5">
              {windows.map(({ bucket, key }) => (
                <StatusBarUsageLimit
                  key={key}
                  name={formatShortPoolWindowName(bucket, t)}
                  window={bucket}
                  display={display}
                  narrow={narrow}
                  // Show the reset once the pool is nearly spent, by consumption whatever the % display.
                  showReset={clampUsedPercent(bucket.usedPercent) >= USAGE_WARNING_PERCENT}
                  now={now}
                />
              ))}
            </span>
          </React.Fragment>
        )
      })}
    </>
  )
}
