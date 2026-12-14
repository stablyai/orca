import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { FleetHistory } from '../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'
import {
  fleetHistorySummary,
  fleetHistoryWorkIn,
  type FleetHistoryScope
} from '../../../../shared/orchestration/fleet-dashboard/fleet-history-summary'

/** Busy minutes per hour over the last day, oldest left; parallel work fills a bar sooner. An hour
 *  in which a job failed shows its bar in the destructive color, at least a sliver high. */
export function FleetActivityStrip({
  hourly,
  failedHourly
}: {
  hourly: number[]
  failedHourly: boolean[]
}): React.JSX.Element {
  const t = useTranslate()
  const peak = Math.max(60, ...hourly)
  return (
    <div
      role="img"
      aria-label={t('fleet.history.strip', 'Busy time per hour over the last 24 hours')}
      className="flex h-4 w-full max-w-72 items-end gap-px"
      data-fleet-activity
    >
      {hourly.map((minutes, index) => {
        const failed = failedHourly[index] === true
        return (
          <span
            key={index}
            className="flex h-full flex-1 items-end rounded-[1px] bg-muted"
            title={
              failed
                ? t('fleet.history.stripHourFailed', 'busy minutes: {{n}} · a job failed', {
                    n: minutes
                  })
                : t('fleet.history.stripHour', 'busy minutes: {{n}}', { n: minutes })
            }
            data-fleet-activity-failed={failed ? '' : undefined}
          >
            <span
              className={cn('w-full rounded-[1px]', failed ? 'bg-destructive' : 'bg-primary/70')}
              style={{
                height: minutes > 0 || failed ? `${Math.max(12, (minutes / peak) * 100)}%` : 0
              }}
            />
          </span>
        )
      })}
    </div>
  )
}

/** The strip for one host's or pool's finished work, as of the history's own read time. */
export function FleetScopeActivityStrip({
  history,
  scope
}: {
  history: FleetHistory
  scope: FleetHistoryScope
}): React.JSX.Element {
  const summary = fleetHistorySummary(fleetHistoryWorkIn(history, scope), Date.parse(history.at))
  return <FleetActivityStrip hourly={summary.hourly} failedHourly={summary.failedHourly} />
}
