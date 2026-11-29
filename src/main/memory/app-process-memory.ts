import type { AppProcessMetric } from '../../shared/app-lifecycle/app-environment'
import { clampMemoryMetric } from './memory-metric-clamp'

type Usage = { cpu: number; memory: number; privateMemory: number }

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
}): {
  main: Usage
  renderer: Usage
  other: Usage
  total: Usage
} {
  const main = { cpu: 0, memory: 0, privateMemory: 0 }
  const renderer = { cpu: 0, memory: 0, privateMemory: 0 }
  const other = { cpu: 0, memory: 0, privateMemory: 0 }
  for (const proc of metrics.values()) {
    const type = typeof proc.type === 'string' ? proc.type.toLowerCase() : ''
    const bucket =
      type === 'browser' ? main : type === 'renderer' || type === 'tab' ? renderer : other
    bucket.cpu += clampMemoryMetric(proc.cpu?.percentCPUUsage)
    const memory = memoryOf(proc.pid)
    if (memory !== undefined) {
      bucket.memory += memory
    } else if (allowElectronFallback) {
      bucket.memory += clampMemoryMetric(proc.memory?.workingSetSize) * 1024
    }
    bucket.privateMemory += clampMemoryMetric(psRowOf(proc.pid)?.privateMemory)
  }

  if (daemonPid !== null && !metrics.has(daemonPid)) {
    const row = psRowOf(daemonPid)
    const memory = memoryOf(daemonPid)
    other.cpu += row?.cpu ?? 0
    if (memory !== undefined) {
      other.memory += memory
    }
    other.privateMemory += clampMemoryMetric(row?.privateMemory)
  }
  const total = {
    cpu: main.cpu + renderer.cpu + other.cpu,
    memory: main.memory + renderer.memory + other.memory,
    privateMemory: main.privateMemory + renderer.privateMemory + other.privateMemory
  }
  return { main, renderer, other, total }
}
