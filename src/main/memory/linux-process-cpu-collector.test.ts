import os from 'node:os'
import { performance } from 'node:perf_hooks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildProcessIndex } from './process-index'

const proc = vi.hoisted(() => ({
  nowMs: 0,
  stats: new Map<number, { userTicks: number; systemTicks?: number; startTicks: number }>(),
  whileSleeping: () => {}
}))

// Stands in for /proc: the file descriptor is the PID.
vi.mock('node:fs', () => ({
  open: (path: string, _flags: string, done: (error: Error | null, fd: number) => void) => {
    const pid = Number(path.split('/')[2])
    done(proc.stats.has(pid) ? null : new Error('ENOENT'), pid)
  },
  read: (
    pid: number,
    buffer: Buffer,
    _offset: number,
    _length: number,
    _position: null,
    done: (error: null, length: number) => void
  ) => {
    const stat = proc.stats.get(pid)!
    // The name holds spaces and a parenthesis, as a real one may.
    done(
      null,
      buffer.write(
        `${pid} (a ) b) S 1 1 1 0 -1 0 0 0 0 0 ${stat.userTicks} ${stat.systemTicks ?? 0} 0 0 20 0 1 0 ${stat.startTicks} 0 0`
      )
    )
  },
  close: (_fd: number, done: () => void) => done()
}))

vi.mock('node:timers/promises', () => ({
  setTimeout: async (ms: number) => {
    proc.nowMs += ms
    proc.whileSleeping()
  }
}))

/** A sweep as ps reports it: every CPU figure a life average, PID 1 above the rest. */
async function sweep(...pids: number[]): Promise<Record<number, number>> {
  const { applyLinuxProcessCpu } = await import('./linux-process-cpu-collector')
  const rows = [1, ...pids].map((pid) => ({ pid, ppid: pid === 1 ? 0 : 1, cpu: 89, memory: 0 }))
  await applyLinuxProcessCpu(buildProcessIndex(rows, null, 'rss'), [1], [])
  return Object.fromEntries(rows.slice(1).map((row) => [row.pid, row.cpu]))
}

describe('applyLinuxProcessCpu', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.spyOn(performance, 'now').mockImplementation(() => proc.nowMs)
    // Booted 100 s before the clock above started, so the first call reads at tick 10_120.
    vi.spyOn(os, 'uptime').mockImplementation(() => 100 + proc.nowMs / 1000)
    proc.nowMs = 1_000
    proc.stats = new Map([
      [1, { userTicks: 0, startTicks: 1 }],
      [10, { userTicks: 1_500, startTicks: 100 }],
      [11, { userTicks: 40, startTicks: 200 }]
    ])
    proc.whileSleeping = () => {
      const busy = proc.stats.get(10)
      if (busy) {
        busy.userTicks += 6
        busy.systemTicks = (busy.systemTicks ?? 0) + 4
      }
    }
  })

  afterEach(() => vi.restoreAllMocks())

  it('takes a short second reading with no recent one, and never keeps the life average', async () => {
    // 10 ticks are 100 ms of CPU over 200 ms.
    expect(await sweep(10, 11)).toEqual({ 10: 50, 11: 0 })

    // 600 ticks over the minute are 10%, which the pause must not report.
    proc.nowMs += 60_000
    proc.stats.get(10)!.userTicks += 600
    expect(await sweep(10, 11)).toEqual({ 10: 50, 11: 0 })
  })

  it('rates the time between two readings, without a reused PID inheriting a baseline', async () => {
    await sweep(10, 11)

    proc.nowMs += 2_000
    proc.stats.get(10)!.userTicks += 60
    proc.stats.get(10)!.systemTicks! += 40
    // PID 11 now belongs to a process started since, as PID 12 does; PID 13 has exited.
    proc.stats.set(11, { userTicks: 60, startTicks: 10_200 })
    proc.stats.set(12, { userTicks: 20, startTicks: 10_201 })
    expect(await sweep(10, 11, 12, 13)).toEqual({ 10: 50, 11: 30, 12: 10, 13: 0 })

    // Too soon for a new rate, so the last one stands.
    proc.nowMs += 100
    proc.stats.get(10)!.userTicks += 500
    expect(await sweep(10)).toEqual({ 10: 50 })
  })

  it('gives an older process with no earlier reading a rate only from the next one', async () => {
    await sweep(10)

    proc.nowMs += 2_000
    proc.stats.set(14, { userTicks: 5_000, startTicks: 9_000 })
    expect(await sweep(10, 14)).toEqual({ 10: 0, 14: 0 })

    proc.nowMs += 2_000
    proc.stats.get(14)!.userTicks += 100
    expect(await sweep(10, 14)).toEqual({ 10: 0, 14: 50 })
  })

  it('does not take an old process for new where a container shows its own uptime', async () => {
    vi.mocked(os.uptime).mockImplementation(() => proc.nowMs / 1000)
    // This process: started at tick 9_000, 11 s ago.
    vi.spyOn(process, 'uptime').mockReturnValue(11)
    proc.stats.set(process.pid, { userTicks: 0, startTicks: 9_000 })
    await sweep(process.pid)

    proc.nowMs += 2_000
    proc.stats.set(14, { userTicks: 5_000, startTicks: 9_500 })
    expect(await sweep(process.pid, 14)).toMatchObject({ 14: 0 })
  })

  it('keeps what ps reported where /proc cannot be read', async () => {
    proc.stats.clear()
    expect(await sweep(10, 11)).toEqual({ 10: 89, 11: 89 })
  })
})
