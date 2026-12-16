import React from 'react'
import type { RateLimitBucket } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  createPoolGroupLabelIndex,
  formatPoolGroupLabel,
  type GroupedUsagePool
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { compareUsageWindows } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { formatPoolWindowLabel } from './usage-pool-label'
import { formatBareUsagePercentage } from './usage-percentage-label'
import { useTranslate } from '../../../i18n/use-translate'
import { evaluateUsagePace, getUsagePaceTextStyle } from '@/lib/usage-pace'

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

/** Render named model pools with their window percentages as flex children of the usage segment. */
export function GroupedPoolUsage({
  visibleBuckets,
  allBuckets,
  display,
  now,
  paceNow
}: {
  visibleBuckets: readonly GroupedUsagePool[]
  allBuckets: readonly RateLimitBucket[]
  display: UsagePercentageDisplay
  now?: number
  paceNow?: number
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
            {windows.map(({ bucket, key }, index) => {
              const percentage = formatBareUsagePercentage(bucket.usedPercent, display, t)
              const window = formatPoolWindowLabel(bucket, t, now)
              const pace = evaluateUsagePace(bucket, paceNow ?? now)
              return (
                <React.Fragment key={key}>
                  {index > 0 ? <span className="text-muted-foreground">·</span> : null}
                  <span
                    className="usage-pace-text tabular-nums"
                    style={getUsagePaceTextStyle(pace.color)}
                  >
                    {`${percentage} ${window}`.trim()}
                  </span>
                </React.Fragment>
              )
            })}
          </React.Fragment>
        )
      })}
    </>
  )
}
