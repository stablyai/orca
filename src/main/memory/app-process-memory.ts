import type { AppProcessMetric } from '../../shared/app-lifecycle/app-environment'
import { clampMemoryMetric, measuredMemoryBytes } from './memory-metric-clamp'

type Usage = { cpu: number; memory: number; privateMemory: number }
type AppUsage = { main: Usage; renderer: Usage; other: Usage; total: Usage }

export function accountAppProcesses({
  metrics,
  memoryOf,
  psRowOf,
  allowElectronFallback,
  daemonPid
}: {
  metrics: ReadonlyMap<number, AppProcessMetric>
  memoryOf: (pid: number) => number | undefined
  psRowOf: (pid: number) => { cpu: number; privateMemory?: number } | undefined
  allowElectronFallback: boolean
  daemonPid: number | null
}): AppUsage {
  const main = { cpu: 0, memory: 0, privateMemory: 0 }
  const renderer = { cpu: 0, memory: 0, privateMemory: 0 }
  const other = { cpu: 0, memory: 0, privateMemory: 0 }
  for (const proc of metrics.values()) {
    const type = typeof proc.type === 'string' ? proc.type.toLowerCase() : ''
    const bucket =
      type === 'browser' ? main : type === 'renderer' || type === 'tab' ? renderer : other
    bucket.cpu += clampMemoryMetric(proc.cpu?.percentCPUUsage)
    const workingSet = proc.memory?.workingSetSize
    const memory =
      memoryOf(proc.pid) ??
      (allowElectronFallback && typeof workingSet === 'number'
        ? measuredMemoryBytes(workingSet * 1024)
        : undefined)
    if (memory === undefined) {
      throw new Error('memory_snapshot_incomplete: app process memory unavailable')
    }
    bucket.memory += memory
    bucket.privateMemory += clampMemoryMetric(psRowOf(proc.pid)?.privateMemory)
  }

  if (daemonPid !== null && !metrics.has(daemonPid)) {
    const row = psRowOf(daemonPid)
    const memory = memoryOf(daemonPid)
    other.cpu += row?.cpu ?? 0
    if (memory === undefined) {
      throw new Error('memory_snapshot_incomplete: daemon memory unavailable')
    }
    other.memory += memory
    other.privateMemory += clampMemoryMetric(row?.privateMemory)
  }
  const total = {
    cpu: main.cpu + renderer.cpu + other.cpu,
    memory: main.memory + renderer.memory + other.memory,
    privateMemory: main.privateMemory + renderer.privateMemory + other.privateMemory
  }
  return { main, renderer, other, total }
}
