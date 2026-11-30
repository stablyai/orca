import type { AppEnvironment, AppProcessMetric } from '../../shared/app-lifecycle/app-environment'
import type { AppMemory, UsageValues } from '../../shared/diagnostics/process-stats-types'
import type { ProcIndex } from './process-index'
import { measuredMemoryBytes } from './memory-metric-clamp'
import { clampMemoryMetric, optionalCommitField } from './memory-snapshot-values'

export type ElectronAppBuckets = {
  app: Omit<AppMemory, 'history'>
  browser: UsageValues
  hasBrowserProcesses: boolean
}

const EMPTY_PIDS: ReadonlySet<number> = new Set()

export function readElectronAppMetrics(
  env: Pick<AppEnvironment, 'getAppMetrics' | 'getBrowserRendererPids'>
): { metrics: ReadonlyMap<number, AppProcessMetric>; browserPids: ReadonlySet<number> } {
  const metrics = new Map<number, AppProcessMetric>()
  for (const metric of env.getAppMetrics()) {
    if (!metrics.has(metric.pid)) {
      metrics.set(metric.pid, metric)
    }
  }
  const browserPids = metrics.size > 0 ? (env.getBrowserRendererPids?.() ?? EMPTY_PIDS) : EMPTY_PIDS
  return { metrics, browserPids }
}

export function bucketElectronMetrics(
  metrics: ReadonlyMap<number, AppProcessMetric>,
  processIndex: ProcIndex,
  browserRendererPids: ReadonlySet<number>,
  daemonPid: number | null,
  footprints?: ReadonlyMap<number, number>
): ElectronAppBuckets {
  const main = { cpu: 0, memory: 0, privateMemory: 0 }
  const renderer = { cpu: 0, memory: 0, privateMemory: 0 }
  const other = { cpu: 0, memory: 0, privateMemory: 0 }
  const browser = { cpu: 0, memory: 0, privateMemory: 0 }
  let hasBrowserProcesses = false

  for (const proc of metrics.values()) {
    const row = processIndex.byPid.get(proc.pid)
    const cpu = clampMemoryMetric(proc.cpu?.percentCPUUsage)
    const workingSet = proc.memory?.workingSetSize
    const memoryBytes = footprints
      ? footprints.get(proc.pid)
      : (row?.memory ??
        (typeof workingSet === 'number' ? measuredMemoryBytes(workingSet * 1024) : undefined))
    if (memoryBytes === undefined) {
      throw new Error('memory_snapshot_incomplete: app process memory unavailable')
    }
    // Electron does not report helper-process commit; reuse the host sweep.
    const privateBytes = clampMemoryMetric(row?.privateMemory)

    const type = (typeof proc.type === 'string' ? proc.type : '').toLowerCase()
    let target = other
    if (type === 'browser') {
      target = main
    } else if (type === 'renderer' || type === 'tab') {
      if (browserRendererPids.has(proc.pid)) {
        target = browser
        hasBrowserProcesses = true
      } else {
        target = renderer
      }
    }

    target.cpu += cpu
    target.memory += memoryBytes
    target.privateMemory += privateBytes
  }

  // The terminal daemon is detached from Electron, so getAppMetrics omits it; its PTY children stay with their worktrees.
  if (daemonPid !== null && !metrics.has(daemonPid)) {
    const daemon = processIndex.byPid.get(daemonPid)
    const memoryBytes = footprints ? footprints.get(daemonPid) : daemon?.memory
    if (memoryBytes === undefined) {
      throw new Error('memory_snapshot_incomplete: daemon memory unavailable')
    }
    other.cpu += daemon?.cpu ?? 0
    other.memory += memoryBytes
    other.privateMemory += clampMemoryMetric(daemon?.privateMemory)
  }

  const usage = (bucket: typeof main): UsageValues => ({
    cpu: bucket.cpu,
    memory: bucket.memory,
    ...optionalCommitField(processIndex.hasPrivateMemory, bucket.privateMemory)
  })

  return {
    app: {
      main: usage(main),
      renderer: usage(renderer),
      other: usage(other),
      ...usage({
        cpu: main.cpu + renderer.cpu + other.cpu,
        memory: main.memory + renderer.memory + other.memory,
        privateMemory: main.privateMemory + renderer.privateMemory + other.privateMemory
      })
    },
    browser: usage(browser),
    hasBrowserProcesses
  }
}
