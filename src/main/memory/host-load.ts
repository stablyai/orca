import { readFile } from 'node:fs/promises'
import os from 'node:os'
import type { HostLoad } from '../../shared/diagnostics/host-load'
import { readHostMemoryUse } from './host-memory'

const REUSE_MS = 1_000
// /proc/stat counts in USER_HZ, which Linux fixes at 100 for userspace.
const LINUX_TICK_MS = 10

type CpuTimes = Pick<HostLoad, 'cpuBusyMs' | 'cpuTotalMs'>

let latest: { startedAt: number; load: Promise<HostLoad> } | null = null

/** Cheap enough to poll: host counters only, never a process sweep. Clients asking together share one read. */
export function readHostLoad(): Promise<HostLoad> {
  const now = performance.now()
  if (latest && now - latest.startedAt < REUSE_MS) {
    return latest.load
  }
  const load = collectHostLoad()
  latest = { startedAt: now, load }
  return load
}

async function collectHostLoad(): Promise<HostLoad> {
  const [cpu, memory] = await Promise.all([readCpuTimes(), readHostMemoryUse()])
  return { ...cpu, ...memory }
}

async function readCpuTimes(): Promise<CpuTimes> {
  if (os.platform() === 'linux') {
    // os.cpus() reads several files per core synchronously here.
    const stat = await readFile('/proc/stat', 'utf8').catch(() => null)
    const parsed = stat === null ? null : parseLinuxCpuTimes(stat)
    if (parsed) {
      return parsed
    }
  }
  let cpuBusyMs = 0
  let cpuTotalMs = 0
  for (const { times } of os.cpus()) {
    // Windows already counts interrupt time in sys.
    const irq = os.platform() === 'win32' ? 0 : times.irq
    const busy = times.user + times.nice + times.sys + irq
    cpuBusyMs += busy
    cpuTotalMs += busy + times.idle
  }
  return { cpuBusyMs, cpuTotalMs }
}

export function parseLinuxCpuTimes(stat: string): CpuTimes | null {
  // guest and guest_nice are already counted in user and nice.
  const match = /^cpu +(\d+) (\d+) (\d+) (\d+)(?: (\d+) (\d+) (\d+)(?: (\d+))?)?/m.exec(stat)
  if (!match) {
    return null
  }
  const [user, nice, system, idle, iowait, irq, softirq, steal] = match
    .slice(1)
    .map((ticks) => Number(ticks ?? 0) * LINUX_TICK_MS)
  const cpuBusyMs = user + nice + system + irq + softirq + steal
  return { cpuBusyMs, cpuTotalMs: cpuBusyMs + idle + iowait }
}
