import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  computeHostCpuUsagePercent,
  sampleDiagnosticsCpuUsage,
  sampleHostCpuUsage
} from './host-cpu-usage'

const ROOT = '/sys/fs/cgroup'

function cpu(user: number, idle: number, other: Partial<os.CpuInfo['times']> = {}): os.CpuInfo {
  return { model: 'CPU', speed: 0, times: { user, idle, nice: 0, sys: 0, irq: 0, ...other } }
}

async function sample(before: os.CpuInfo[], after: os.CpuInfo[]): Promise<number | null> {
  const cpus = vi.spyOn(os, 'cpus').mockReturnValueOnce(before).mockReturnValueOnce(after)
  const result = sampleHostCpuUsage()
  await vi.runAllTimersAsync()
  cpus.mockRestore()
  return result
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('measures idle, partial and saturated CPU with fresh intervals on consecutive calls', async () => {
  expect(await sample([cpu(100, 100)], [cpu(100, 200)])).toBe(0)
  expect(await sample([cpu(150, 300)], [cpu(175, 375)])).toBe(25)
  expect(await sample([cpu(200, 500)], [cpu(250, 550)])).toBe(50)
  expect(await sample([cpu(300, 700)], [cpu(400, 700)])).toBe(100)
})

it('weights cores by elapsed ticks, counts all busy states on Linux, and rounds to tenths', () => {
  expect(
    computeHostCpuUsagePercent(
      [cpu(20, 20), cpu(10, 10)],
      [cpu(27, 20, { nice: 3, sys: 20, irq: 5 }), cpu(10, 71)],
      'linux'
    )
  ).toBe(36.5)
})

it.each([
  ['win32', 20],
  ['linux', 27.3]
] as const)('counts interrupt time once on %s', (platform, expected) => {
  expect(
    computeHostCpuUsagePercent([cpu(0, 0)], [cpu(0, 80, { sys: 20, irq: 10 })], platform)
  ).toBe(expected)
})

it('returns unknown for missing, stationary, reset, overflowing or resized counters', async () => {
  expect(await sample([], [])).toBeNull()
  expect(await sample([cpu(10, 10)], [])).toBeNull()
  expect(await sample([cpu(10, 10)], [cpu(10, 10)])).toBeNull()
  expect(await sample([cpu(10, 10)], [cpu(30, 9)])).toBeNull()
  expect(await sample([cpu(10, 10)], [cpu(Number.POSITIVE_INFINITY, 20)])).toBeNull()
  expect(await sample([cpu(0, 0)], [cpu(Number.MAX_SAFE_INTEGER, 1)])).toBeNull()
  expect(await sample([cpu(10, 10)], [cpu(20, 20), cpu(20, 20)])).toBeNull()
})

it('returns null instead of throwing when os.cpus fails', async () => {
  vi.spyOn(os, 'cpus').mockImplementation(() => {
    throw new Error('cpus unavailable')
  })
  await expect(sampleHostCpuUsage()).resolves.toBeNull()
  vi.restoreAllMocks()
  // The shared diagnostics sampler contains the same failure.
  vi.spyOn(os, 'cpus').mockImplementation(() => {
    throw new Error('cpus unavailable')
  })
  const result = sampleDiagnosticsCpuUsage(undefined, {
    platform: 'darwin',
    readFile: async () => {
      throw new Error('missing')
    },
    exists: async () => false
  })
  await vi.runAllTimersAsync()
  await expect(result).resolves.toEqual({ hostCpuUsagePercent: null })
})

it('returns null without touching os.cpus or container I/O when already aborted', async () => {
  const cpus = vi.spyOn(os, 'cpus')
  let reads = 0
  const controller = new AbortController()
  controller.abort()
  await expect(sampleHostCpuUsage(controller.signal)).resolves.toBeNull()
  const result = await sampleDiagnosticsCpuUsage(controller.signal, {
    platform: 'linux',
    readFile: async () => {
      reads += 1
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    },
    exists: async () => false
  })
  expect(result).toEqual({ hostCpuUsagePercent: null })
  expect(cpus).not.toHaveBeenCalled()
  expect(reads).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('drops the result when the signal aborts while the container finish is awaiting', async () => {
  const controller = new AbortController()
  const MOUNT = `10 1 0:26 / ${ROOT} rw - cgroup2 cgroup2 rw\n`
  const files: Record<string, string> = {
    '/proc/1/environ': 'container=docker\0',
    '/proc/1/cgroup': '0::/\n',
    '/proc/self/mountinfo': MOUNT,
    '/proc/1/ns/cgroup': 'cgroup:[4026532213]\n',
    '/proc/self/ns/cgroup': 'cgroup:[4026532213]\n',
    [`${ROOT}/cgroup.controllers`]: 'cpu memory\n',
    [`${ROOT}/cpu.stat`]: 'usage_usec 0\n',
    [`${ROOT}/cpu.max`]: '200000 100000\n',
    [`${ROOT}/cpuset.cpus.effective`]: '0-1\n'
  }
  let statReads = 0
  const pending = sampleDiagnosticsCpuUsage(controller.signal, {
    platform: 'linux',
    readFile: async (filePath: string) => {
      if (filePath.endsWith('cpu.stat')) {
        statReads += 1
        if (statReads === 2) {
          // Abort while finish() is inside its final counter read.
          controller.abort()
        }
      }
      const content = files[filePath]
      if (content === undefined) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
      return content
    },
    readLink: async (linkPath: string) => {
      const target = files[linkPath]
      if (target === undefined) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
      return target.trim()
    },
    exists: async () => false,
    nowNs: () => (statReads < 2 ? 0n : 1_000_000_000n)
  })
  await vi.runAllTimersAsync()
  await expect(pending).resolves.toEqual({ hostCpuUsagePercent: null })
  expect(statReads).toBe(2)
})

it.each(['begin', 'finish'] as const)(
  'stops waiting on a %s read that never settles and still reports host CPU',
  async (stalledHalf) => {
    vi.spyOn(os, 'cpus')
      .mockReturnValueOnce([cpu(100, 100)])
      .mockReturnValueOnce([cpu(150, 150)])
    const files: Record<string, string> = {
      '/proc/1/environ': 'container=docker\0',
      '/proc/1/cgroup': '0::/\n',
      '/proc/self/mountinfo': `10 1 0:26 / ${ROOT} rw - cgroup2 cgroup2 rw\n`,
      '/proc/1/ns/cgroup': 'cgroup:[4026532213]\n',
      '/proc/self/ns/cgroup': 'cgroup:[4026532213]\n',
      [`${ROOT}/cgroup.controllers`]: 'cpu memory\n',
      [`${ROOT}/cpu.stat`]: 'usage_usec 0\n',
      [`${ROOT}/cpu.max`]: '200000 100000\n',
      [`${ROOT}/cpuset.cpus.effective`]: '0-1\n'
    }
    const never = new Promise<string>(() => {})
    let statReads = 0
    let settled = false
    // No caller signal: only the sampler's own deadline can end the wait.
    const pending = sampleDiagnosticsCpuUsage(undefined, {
      platform: 'linux',
      readFile: (filePath: string) => {
        if (filePath.endsWith('cpu.stat')) {
          statReads += 1
          if (statReads === (stalledHalf === 'begin' ? 1 : 2)) {
            return never
          }
        }
        const content = files[filePath]
        return content === undefined
          ? Promise.reject(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
          : Promise.resolve(content)
      },
      readLink: async (linkPath: string) => files[linkPath].trim(),
      exists: async () => false,
      nowNs: () => 0n
    })
    void pending.then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(settled).toBe(true)
    await expect(pending).resolves.toEqual({
      hostCpuUsagePercent: 50,
      container: {
        containerCpuUsagePercent: null,
        containerCpuLimitCores: null,
        containerCpuLimitBasis: 'unavailable'
      }
    })
    expect(statReads).toBe(stalledHalf === 'begin' ? 1 : 2)
    expect(vi.getTimerCount()).toBe(0)
  }
)

it('returns null as soon as the signal aborts a hanging container read', async () => {
  const controller = new AbortController()
  // A read that never settles: only an abort-aware race can make the sample return.
  const hanging = new Promise<string>(() => {})
  const pending = sampleDiagnosticsCpuUsage(controller.signal, {
    platform: 'linux',
    readFile: () => hanging,
    readLink: () => hanging,
    exists: async () => false
  })
  // Let beginContainerCpuSample reach its first hanging read, then abort.
  await Promise.resolve()
  await Promise.resolve()
  controller.abort()
  const result = await pending
  expect(result).toEqual({ hostCpuUsagePercent: null })
  expect(vi.getTimerCount()).toBe(0)
})

it('does not surface an unhandled rejection when an abandoned read later fails', async () => {
  const controller = new AbortController()
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason)
  }
  process.on('unhandledRejection', onUnhandled)
  try {
    let rejectRead: (error: Error) => void = () => {}
    const failing = new Promise<string>((_, reject) => {
      rejectRead = reject
    })
    const pending = sampleDiagnosticsCpuUsage(controller.signal, {
      platform: 'linux',
      readFile: () => failing,
      readLink: () => failing,
      exists: async () => false
    })
    await Promise.resolve()
    controller.abort()
    await expect(pending).resolves.toEqual({ hostCpuUsagePercent: null })
    // The abandoned read failing afterwards must be swallowed, not raised globally.
    rejectRead(Object.assign(new Error('late EACCES'), { code: 'EACCES' }))
    // Flush microtasks and one timer tick so any unhandled rejection would be reported.
    await Promise.resolve()
    await Promise.resolve()
    expect(unhandled).toEqual([])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

it('resolves null immediately when the shared window is aborted', async () => {
  const controller = new AbortController()
  const pending = sampleHostCpuUsage(controller.signal)
  controller.abort()
  await expect(pending).resolves.toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})
