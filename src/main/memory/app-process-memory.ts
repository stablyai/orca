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
  metrics: readonly AppProcessMetric[]
  memoryOf: (pid: number) => number | undefined
  psRowOf: (pid: number) => { cpu: number; privateMemory?: number } | undefined
  allowElectronFallback: boolean
  daemonPid: number | null
}): {
  main: Usage
  renderer: Usage
  other: Usage
  total: Usage
  electronPids: ReadonlySet<number>
  daemonIncluded: boolean
} {
  const main = { cpu: 0, memory: 0, privateMemory: 0 }
  const renderer = { cpu: 0, memory: 0, privateMemory: 0 }
  const other = { cpu: 0, memory: 0, privateMemory: 0 }
  const electronPids = new Set<number>()
  for (const proc of metrics) {
    if (electronPids.has(proc.pid)) {
      continue
    }
    electronPids.add(proc.pid)
    const type = typeof proc.type === 'string' ? proc.type.toLowerCase() : ''
    const bucket =
      type === 'browser' ? main : type === 'renderer' || type === 'tab' ? renderer : other
    bucket.cpu += clampMemoryMetric(proc.cpu?.percentCPUUsage)
    bucket.memory +=
      memoryOf(proc.pid) ??
      (allowElectronFallback ? clampMemoryMetric(proc.memory?.workingSetSize) * 1024 : 0)
    bucket.privateMemory += clampMemoryMetric(psRowOf(proc.pid)?.privateMemory)
  }

  let daemonIncluded = false
  if (daemonPid !== null && !electronPids.has(daemonPid)) {
    const row = psRowOf(daemonPid)
    const memory = memoryOf(daemonPid)
    if (row || memory !== undefined) {
      daemonIncluded = true
      other.cpu += row?.cpu ?? 0
      other.memory += memory ?? 0
      other.privateMemory += clampMemoryMetric(row?.privateMemory)
    }
  }
  const total = {
    cpu: main.cpu + renderer.cpu + other.cpu,
    memory: main.memory + renderer.memory + other.memory,
    privateMemory: main.privateMemory + renderer.privateMemory + other.privateMemory
  }
  return { main, renderer, other, total, electronPids, daemonIncluded }
}
