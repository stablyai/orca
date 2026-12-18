import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computeHostCpuUsagePercent, sampleHostCpuUsage } from './host-cpu-usage'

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
