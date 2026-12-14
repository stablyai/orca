import type { FleetHostResourceSample } from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import { formatBytes } from '../../../src/shared/text/format-bytes'
import type { Translate } from '../i18n/mobile-i18n'

export type HostMetricId = 'cpu' | 'memory' | 'disk' | 'slots'

/** One labeled bar: `percent` is null when the host gave no total to measure against. */
export type HostMetric = { id: HostMetricId; percent: number | null; detail: string }

export type HostMetricTone = 'normal' | 'warning' | 'danger'

const MIB = 1024 * 1024

export function hostMetricTone(percent: number | null): HostMetricTone {
  return percent === null || percent <= 80 ? 'normal' : percent <= 95 ? 'warning' : 'danger'
}

function ratio(used: number, total: number | null): number | null {
  return total !== null && total > 0 ? (used / total) * 100 : null
}

/** One-minute load per core: a CPU's share busy, over 100 when work waits for a core. */
export function hostCpuPercent(sample: FleetHostResourceSample): number | null {
  return sample.load1 === null || sample.cpuCount === null || sample.cpuCount <= 0
    ? null
    : (sample.load1 / sample.cpuCount) * 100
}

export function hostMemoryPercent(sample: FleetHostResourceSample): number | null {
  return sample.ramTotalMib === null || sample.ramAvailableMib === null
    ? null
    : ratio(sample.ramTotalMib - sample.ramAvailableMib, sample.ramTotalMib)
}

export function hostSlotsPercent(sample: FleetHostResourceSample): number | null {
  return ratio(sample.workers, sample.maxWorkers)
}

/** CPU, memory, disk and worker slots, each with the detail line under its bar; a metric the
 *  host did not report is left out. */
export function hostResourceMetrics(t: Translate, sample: FleetHostResourceSample): HostMetric[] {
  const metrics: HostMetric[] = []
  if (sample.cpuCount !== null) {
    metrics.push({
      id: 'cpu',
      percent: hostCpuPercent(sample),
      detail:
        sample.load1 === null
          ? t('fleet.resources.cores', '{{count}} cores', { count: sample.cpuCount })
          : t('fleet.resources.load', 'load {{load}} · {{count}} cores', {
              load: sample.load1.toFixed(1),
              count: sample.cpuCount
            })
    })
  }
  if (sample.ramTotalMib !== null && sample.ramAvailableMib !== null) {
    metrics.push({
      id: 'memory',
      percent: hostMemoryPercent(sample),
      detail: t('fleet.resources.usedOf', '{{used}} of {{total}}', {
        used: formatBytes((sample.ramTotalMib - sample.ramAvailableMib) * MIB),
        total: formatBytes(sample.ramTotalMib * MIB)
      })
    })
  }
  if (sample.diskFreeMib !== null) {
    const total = sample.diskTotalMib ?? null
    metrics.push({
      id: 'disk',
      percent: total === null ? null : ratio(total - sample.diskFreeMib, total),
      detail:
        total === null
          ? t('fleet.resources.free', '{{free}} free', {
              free: formatBytes(sample.diskFreeMib * MIB)
            })
          : t('fleet.resources.usedOf', '{{used}} of {{total}}', {
              used: formatBytes((total - sample.diskFreeMib) * MIB),
              total: formatBytes(total * MIB)
            })
    })
  }
  metrics.push({
    id: 'slots',
    percent: hostSlotsPercent(sample),
    detail:
      sample.maxWorkers === null
        ? t('fleet.resources.slotsUncapped', '{{used}} running · no cap', { used: sample.workers })
        : t('fleet.resources.usedOf', '{{used}} of {{total}}', {
            used: sample.workers,
            total: sample.maxWorkers
          })
  })
  return metrics
}
