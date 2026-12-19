import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { FleetHost } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  fleetHostResourceSample,
  type HostResourceLevels
} from '../../../../shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import {
  hostMetricTone,
  hostResourceMetrics,
  type HostMetric,
  type HostMetricId,
  type HostMetricTone
} from '../../../../shared/orchestration/fleet-dashboard/fleet-host-metrics'

// Each metric keeps its colour, as the resource popover's; past 80% and 95% it turns warning, then danger.
const METRIC_FILL: Record<HostMetricId, string> = {
  cpu: 'bg-blue-500 dark:bg-blue-400',
  memory: 'bg-violet-500 dark:bg-violet-400',
  disk: 'bg-teal-500 dark:bg-teal-400',
  slots: 'bg-muted-foreground'
}

function fillClass(id: HostMetricId, tone: HostMetricTone): string {
  return tone === 'danger'
    ? 'bg-destructive'
    : tone === 'warning'
      ? 'bg-status-warning'
      : METRIC_FILL[id]
}

function percentText(percent: number | null): string {
  return percent === null ? '—' : `${Math.round(percent)}%`
}

/** Labeled bars, percentage right, detail under each on one line; `compact` fits a popover's
 *  width with the shorter detail, the full one in the tooltip. */
export function HostMetricBarList({
  metrics,
  compact = false
}: {
  metrics: readonly HostMetric[]
  compact?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const labels: Record<HostMetricId, string> = {
    cpu: t('fleet.resources.metric.cpu', 'CPU'),
    memory: t('fleet.resources.metric.memory', 'Memory'),
    disk: t('fleet.resources.metric.disk', 'Disk'),
    slots: t('fleet.resources.metric.slots', 'Worker slots')
  }
  return (
    <ul
      className={cn(
        'grid',
        compact
          ? 'grid-cols-3 gap-x-2.5 gap-y-1 text-2xs'
          : 'mt-1 grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-x-4 gap-y-1.5 text-xs'
      )}
      data-host-metric-bars=""
    >
      {metrics.map((metric) => {
        const tone = hostMetricTone(metric.percent)
        const width = Math.min(100, Math.max(0, metric.percent ?? 0))
        return (
          <li key={metric.id} className="min-w-0">
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-muted-foreground">{labels[metric.id]}</span>
              <span
                className={cn(
                  'shrink-0 tabular-nums',
                  tone === 'danger' && 'text-destructive',
                  tone === 'warning' && 'text-status-warning-text'
                )}
              >
                {percentText(metric.percent)}
              </span>
            </div>
            <div
              className="mt-0.5 h-1 overflow-hidden rounded-full bg-muted"
              role="meter"
              aria-label={labels[metric.id]}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={metric.percent === null ? undefined : Math.round(width)}
              aria-valuetext={`${percentText(metric.percent)}, ${metric.detail}`}
            >
              <div
                className={cn('h-full rounded-full', fillClass(metric.id, tone))}
                style={{ width: `${width}%` }}
              />
            </div>
            <div
              className="mt-0.5 truncate text-muted-foreground tabular-nums"
              title={metric.detail}
            >
              {compact ? (metric.compactDetail ?? metric.detail) : metric.detail}
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/** CPU, memory and disk as compact bars, without worker slots: for views that name the worker
 *  count elsewhere. */
export function HostResourceBars({ levels }: { levels: HostResourceLevels }): React.JSX.Element {
  const t = useTranslate()
  const metrics = hostResourceMetrics(t, levels).filter((metric) => metric.id !== 'slots')
  return <HostMetricBarList metrics={metrics} compact />
}

/** A host's CPU, memory, disk and worker slots as bars; a host that takes no work leaves slots out. */
export function FleetHostMetricBars({
  host,
  at,
  slots = true
}: {
  host: FleetHost
  at: string
  slots?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const metrics = hostResourceMetrics(t, fleetHostResourceSample(host, at))
  return <HostMetricBarList metrics={slots ? metrics : metrics.filter((m) => m.id !== 'slots')} />
}
