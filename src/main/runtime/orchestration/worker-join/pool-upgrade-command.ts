import type {
  JoinablePool,
  WorkerChart
} from '../../../../shared/orchestration/worker-join/worker-join-contract'
import type { PoolChartValues } from '../../../../shared/orchestration/worker-join/pool-manager-contract'
import { poolChartOwnSettings } from './pool-chart-values'
import { poolMode } from '../../../../shared/orchestration/worker-join/pool-on-demand-settings'
import { renderHelmSets, shellWord } from '../../../../shared/orchestration/helm/helm-command-words'
import { pinnedChartRef } from '../../../../shared/orchestration/worker-join/worker-chart-pin'

/**
 * The chart values the pool's settings name but its manager does not run with (by values.yaml
 * path); empty when they agree, or before the manager reported.
 */
export function poolChartDrift(pool: JoinablePool, running: PoolChartValues | null): string[] {
  if (!running) {
    return []
  }
  const drift: string[] = []
  if (pool.image !== running.image) {
    drift.push('image.repository', 'image.digest')
  }
  if ((pool.persistentStorage ?? true) !== running.persistence) {
    drift.push('persistence.enabled')
  }
  if ((pool.storageClass ?? null) !== running.storageClass) {
    drift.push('persistence.storageClass')
  }
  if (pool.storageGib !== running.storageGib) {
    drift.push('persistence.size')
  }
  // Only on-demand pools set it; an older manager reports none and runs the chart's reuse.
  if (
    poolMode(pool) === 'on-demand' &&
    pool.volumeOnRetire &&
    pool.volumeOnRetire !== (running.volumeRetire ?? 'reuse')
  ) {
    drift.push('persistence.onRetire')
  }
  if (pool.managerCpu !== undefined && pool.managerCpu !== running.managerCpu) {
    drift.push('manager.resources.requests.cpu')
  }
  if (pool.managerMemoryMib !== undefined && pool.managerMemoryMib !== running.managerMemoryMib) {
    drift.push('manager.resources.requests.memory', 'manager.resources.limits.memory')
  }
  if (pool.networkPolicy !== undefined && pool.networkPolicy !== running.networkPolicy) {
    drift.push('networkPolicy.enabled')
  }
  return drift
}

/**
 * `helm upgrade --reuse-values` of the installed pool with only what changed: the chart values in
 * `paths`, and the chart version when it moved. No join link: the installed Secret keeps it.
 */
export function renderPoolUpgradeCommand(
  pool: JoinablePool,
  chart: WorkerChart,
  paths: readonly string[]
): string {
  const wanted = new Set(paths)
  const settings = poolChartOwnSettings(pool).flatMap(([path, value]) =>
    leafEntries(path, value).filter(([leaf]) => wanted.has(leaf))
  )
  return [
    `helm upgrade ${shellWord(pool.name)} ${shellWord(pinnedChartRef(chart))}`,
    `--namespace ${shellWord(pool.namespace)} --reuse-values`,
    ...renderHelmSets(settings)
  ].join(' \\\n  ')
}

function leafEntries(path: string[], value: unknown): [string, unknown][] {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value).flatMap(([key, child]) => leafEntries([...path, key], child))
  }
  return [[path.join('.'), value]]
}
