import os from 'node:os'

const CPU_SAMPLE_MS = 100
const CPU_TIMES = ['user', 'nice', 'sys', 'irq', 'idle'] as const

// Use a fresh interval even after hours without diagnostics requests.
export async function sampleHostCpuUsage(): Promise<number | null> {
  const before = os.cpus()
  if (before.length === 0) {
    return null
  }
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, CPU_SAMPLE_MS)
  await promise
  return computeHostCpuUsagePercent(before, os.cpus())
}

export function computeHostCpuUsagePercent(
  before: readonly os.CpuInfo[],
  after: readonly os.CpuInfo[],
  platform: NodeJS.Platform = process.platform
): number | null {
  if (before.length !== after.length) {
    return null
  }

  // On Windows, libuv already includes interrupt time in sys.
  const includeIrq = platform !== 'win32'
  let busy = 0
  let idle = 0
  for (let i = 0; i < before.length; i++) {
    for (const key of CPU_TIMES) {
      if (key === 'irq' && !includeIrq) {
        continue
      }
      const start = before[i].times[key]
      const end = after[i].times[key]
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
        return null
      }
      if (key === 'idle') {
        idle += end - start
      } else {
        busy += end - start
      }
    }
  }
  const total = busy + idle
  if (!Number.isSafeInteger(total) || total <= 0) {
    return null
  }
  const percent = (busy / total) * 100
  return Math.round(Math.min(100, Math.max(0, percent)) * 10) / 10
}
