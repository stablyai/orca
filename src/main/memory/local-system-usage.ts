import { cpus, type CpuInfo } from 'node:os'
import type { LocalSystemUsage } from '../../shared/diagnostics/process-stats-types'
import { availablePhysicalKB } from './system-memory-pressure'

type CpuTimes = CpuInfo['times']

export function systemCpuPercent(
  previous: CpuTimes[],
  current: CpuTimes[],
  platform: NodeJS.Platform
): number | null {
  if (current.length !== previous.length) {
    return null
  }
  let busy = 0
  let idle = 0
  for (const [i, times] of current.entries()) {
    const before = previous[i]
    const user = times.user - before.user
    const nice = times.nice - before.nice
    const sys = times.sys - before.sys
    const irq = times.irq - before.irq
    const idleDelta = times.idle - before.idle
    if (Math.min(user, nice, sys, irq, idleDelta) < 0) {
      return null
    }
    // On Windows libuv's system time already includes interrupt time.
    busy += user + nice + sys + (platform === 'win32' ? 0 : irq)
    idle += idleDelta
  }
  const total = busy + idle
  return Number.isFinite(total) && total > 0 ? (busy / total) * 100 : null
}

function readCpuTimes(): CpuTimes[] {
  try {
    return cpus().map((cpu) => cpu.times)
  } catch {
    return []
  }
}

function readMemory(): LocalSystemUsage['memory'] {
  try {
    const info = process.getSystemMemoryInfo()
    const available = availablePhysicalKB(process.platform, info)
    if (
      !Number.isFinite(info.total) ||
      info.total <= 0 ||
      available === null ||
      available > info.total
    ) {
      return null
    }
    return { usedKiB: info.total - available, totalKiB: info.total }
  } catch {
    return null
  }
}

let last: { at: number; times: CpuTimes[]; usage: LocalSystemUsage } | undefined

export function readLocalSystemUsage(): LocalSystemUsage {
  const now = performance.now()
  // Share a sampling window across renderers and discard a pre-sleep baseline.
  if (last && now - last.at < 1_000) {
    return last.usage
  }
  const times = readCpuTimes()
  const usage = {
    cpuPercent:
      last && now - last.at < 10_000 ? systemCpuPercent(last.times, times, process.platform) : null,
    memory: readMemory()
  }
  last = { at: now, times, usage }
  return usage
}
