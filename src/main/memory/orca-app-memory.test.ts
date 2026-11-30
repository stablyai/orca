import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppProcessMetric } from '../../shared/app-lifecycle/app-environment'
import { ORCA_APP_MEMORY_MAX_AGE_MS } from '../../shared/diagnostics/orca-app-memory-reading'
import { bucketElectronMetrics } from './electron-app-metrics'
import {
  getOrcaAppMemory,
  lastOrcaAppMemoryFailureForTest,
  ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS,
  readOrcaAppMemory,
  recordSweptOrcaAppMemory,
  resetOrcaAppMemoryForTest,
  runExclusiveMemorySweep,
  type OrcaAppMemoryDeps
} from './orca-app-memory'
import type { ProcIndex } from './process-index'

const MB = 1024 * 1024
const DAEMON_PID = 50
const T0 = 10_000_000
// Electron reports KiB; on macOS that is resident size, larger than the footprint the panel shows.
const metrics: AppProcessMetric[] = [
  { pid: 10, type: 'Browser', memory: { workingSetSize: 500 * 1024 } },
  { pid: 20, type: 'Tab', memory: { workingSetSize: 900 * 1024 } },
  { pid: 30, type: 'Tab', memory: { workingSetSize: 1500 * 1024 } },
  { pid: 40, type: 'GPU', memory: { workingSetSize: 300 * 1024 } }
]
const browserPids: ReadonlySet<number> = new Set([30])
const SWEPT_ORCA = (400 + 700 + 200 + 100) * MB
const ELECTRON_ORCA = (500 + 900 + 300) * MB
// What the panel's host sweep measured for the same processes.
const swept = new Map([
  [10, 400 * MB],
  [20, 700 * MB],
  [30, 1200 * MB],
  [40, 200 * MB],
  [DAEMON_PID, 100 * MB],
  [999, 5000 * MB]
])

function indexOf(memory: ReadonlyMap<number, number>): ProcIndex {
  return {
    byPid: new Map(
      [...memory].map(([pid, bytes]) => [pid, { pid, ppid: 1, cpu: 0, memory: bytes }])
    ),
    childrenOf: new Map(),
    hasPrivateMemory: false,
    memoryMetric: 'footprint'
  }
}

function deps(overrides: Partial<OrcaAppMemoryDeps> = {}) {
  const clock = { now: T0 }
  const getAppMetrics = vi.fn(() => metrics)
  const readHelperFootprints = vi.fn(() =>
    Promise.resolve<ReadonlyMap<number, number> | null>(swept)
  )
  const readLinuxRss = vi.fn(() => Promise.resolve<number | null>(100 * MB))
  const base: OrcaAppMemoryDeps = {
    env: () => ({ getAppMetrics, getBrowserRendererPids: () => browserPids }),
    platform: 'darwin',
    now: () => clock.now,
    memoryLevel: () => 'none',
    daemonPid: () => DAEMON_PID,
    readHelperFootprints,
    readLinuxRss
  }
  return { deps: { ...base, ...overrides }, getAppMetrics, readHelperFootprints, clock }
}

const focused = (): boolean => true
const blurred = (): boolean => false

afterEach(() => {
  resetOrcaAppMemoryForTest()
  vi.useRealTimers()
})

describe('readOrcaAppMemory', () => {
  it('is the panel’s Orca owner: no embedded browser pages, plus the daemon, host values first', () => {
    const index = indexOf(swept)
    const env = { getAppMetrics: () => metrics, getBrowserRendererPids: () => browserPids }
    const bytes = readOrcaAppMemory(env, index, DAEMON_PID)
    expect(bytes).toBe(SWEPT_ORCA)
    expect(bytes).toBe(bucketElectronMetrics(metrics, index, browserPids, DAEMON_PID).app.memory)
  })
})

describe('getOrcaAppMemory on macOS', () => {
  it('equals the panel sweep for the same footprints, with its own collection time', async () => {
    await expect(getOrcaAppMemory(focused, deps().deps)).resolves.toEqual({
      state: 'measured',
      bytes: SWEPT_ORCA,
      collectedAt: T0
    })
  })

  it('reports unavailable rather than mixing in resident size when the helper missed a process', async () => {
    const partial = new Map(swept)
    partial.delete(40)
    const t = deps({ readHelperFootprints: () => Promise.resolve(partial) })
    await expect(getOrcaAppMemory(focused, t.deps)).resolves.toEqual({ state: 'unavailable' })
    expect(lastOrcaAppMemoryFailureForTest()).toBe('partial')
  })

  it('keeps the last sample with its real time when the helper is missing, and hides it past the age bound', async () => {
    const t = deps({ readHelperFootprints: () => Promise.resolve(null) })
    recordSweptOrcaAppMemory(1234 * MB, indexOf(swept), T0, DAEMON_PID)
    t.clock.now = T0 + ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS
    await expect(getOrcaAppMemory(focused, t.deps)).resolves.toEqual({
      state: 'measured',
      bytes: 1234 * MB,
      collectedAt: T0
    })
    expect(lastOrcaAppMemoryFailureForTest()).toBe('helper-unavailable')
    t.clock.now = T0 + ORCA_APP_MEMORY_MAX_AGE_MS + 1
    await expect(getOrcaAppMemory(focused, t.deps)).resolves.toEqual({ state: 'unavailable' })
  })

  it('drops the read without calling getAppMetrics when focus is lost while the helper runs', async () => {
    let isFocused = true
    const t = deps({
      readHelperFootprints: () => {
        isFocused = false
        return Promise.resolve(swept)
      }
    })
    await expect(getOrcaAppMemory(() => isFocused, t.deps)).resolves.toEqual({
      state: 'unavailable'
    })
    expect(t.getAppMetrics).not.toHaveBeenCalled()
    expect(lastOrcaAppMemoryFailureForTest()).toBe('not-admitted')
  })
})

describe('getOrcaAppMemory on Linux and Windows', () => {
  it('Linux uses Electron’s VmRSS plus the daemon read from /proc, with no helper', async () => {
    const t = deps({ platform: 'linux' })
    await expect(getOrcaAppMemory(focused, t.deps)).resolves.toMatchObject({
      bytes: ELECTRON_ORCA + 100 * MB
    })
    expect(t.readHelperFootprints).not.toHaveBeenCalled()
  })

  it('Linux bounds a stuck /proc read and reports partial', async () => {
    vi.useFakeTimers()
    const t = deps({ platform: 'linux', readLinuxRss: () => new Promise(() => {}) })
    const reading = getOrcaAppMemory(focused, t.deps)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(reading).resolves.toEqual({ state: 'unavailable' })
    expect(lastOrcaAppMemoryFailureForTest()).toBe('partial')
  })

  it('Windows carries the daemon from a sweep only for the same pid and within the age bound', async () => {
    const sweptDaemon = indexOf(new Map([[DAEMON_PID, 80 * MB]]))
    recordSweptOrcaAppMemory(0, sweptDaemon, T0, DAEMON_PID)
    await expect(
      getOrcaAppMemory(focused, deps({ platform: 'win32' }).deps)
    ).resolves.toMatchObject({ bytes: ELECTRON_ORCA + 80 * MB })

    resetOrcaAppMemoryForTest()
    recordSweptOrcaAppMemory(0, sweptDaemon, T0, DAEMON_PID)
    const restarted = deps({ platform: 'win32', daemonPid: () => DAEMON_PID + 1 })
    await expect(getOrcaAppMemory(focused, restarted.deps)).resolves.toEqual({
      state: 'unavailable'
    })

    resetOrcaAppMemoryForTest()
    recordSweptOrcaAppMemory(0, sweptDaemon, T0, DAEMON_PID)
    const aged = deps({ platform: 'win32' })
    aged.clock.now = T0 + ORCA_APP_MEMORY_MAX_AGE_MS + 1
    await expect(getOrcaAppMemory(focused, aged.deps)).resolves.toEqual({ state: 'unavailable' })
  })
})

describe('admission, caps and single flight', () => {
  it('starts nothing for a sender that is not focused, visible and unminimized, or under memory pressure', async () => {
    const t = deps()
    await expect(getOrcaAppMemory(blurred, t.deps)).resolves.toEqual({ state: 'unavailable' })
    await getOrcaAppMemory(focused, { ...t.deps, memoryLevel: () => 'moderate' })
    expect(t.readHelperFootprints).not.toHaveBeenCalled()
    expect(t.getAppMetrics).not.toHaveBeenCalled()
  })

  it('coalesces several windows into one read, and allows one read per 2 minutes process-wide', async () => {
    const t = deps()
    const windowA = getOrcaAppMemory(focused, t.deps)
    const windowB = getOrcaAppMemory(focused, t.deps)
    await expect(windowA).resolves.toMatchObject({ bytes: SWEPT_ORCA })
    await expect(windowB).resolves.toMatchObject({ bytes: SWEPT_ORCA })
    expect(t.readHelperFootprints).toHaveBeenCalledTimes(1)
    t.clock.now += ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS - 1
    await getOrcaAppMemory(focused, t.deps)
    expect(t.readHelperFootprints).toHaveBeenCalledTimes(1)
    t.clock.now += 1
    await getOrcaAppMemory(focused, t.deps)
    expect(t.readHelperFootprints).toHaveBeenCalledTimes(2)
  })

  it('backs off after a failed read', async () => {
    const t = deps({ readHelperFootprints: vi.fn(() => Promise.resolve(null)) })
    const helper = vi.spyOn(t.deps, 'readHelperFootprints')
    await getOrcaAppMemory(focused, t.deps)
    t.clock.now += ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS
    await getOrcaAppMemory(focused, t.deps)
    expect(helper).toHaveBeenCalledTimes(1)
    t.clock.now += ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS
    await getOrcaAppMemory(focused, t.deps)
    expect(helper).toHaveBeenCalledTimes(2)
  })

  it('a sweep waits for a status bar read in flight, so getAppMetrics calls never overlap', async () => {
    let finishHelper: (value: ReadonlyMap<number, number>) => void = () => {}
    const t = deps({
      readHelperFootprints: () =>
        new Promise<ReadonlyMap<number, number>>((resolve) => {
          finishHelper = resolve
        })
    })
    const order: string[] = []
    t.getAppMetrics.mockImplementation(() => {
      order.push('badge')
      return metrics
    })
    const badge = getOrcaAppMemory(focused, t.deps)
    const sweep = runExclusiveMemorySweep(async () => {
      order.push('sweep')
    })
    await Promise.resolve()
    expect(order).toEqual([])
    finishHelper(swept)
    await Promise.all([badge, sweep])
    expect(order).toEqual(['badge', 'sweep'])
  })

  it('a status bar request during a sweep joins it and returns the sweep’s sample', async () => {
    const t = deps()
    let finishSweep: () => void = () => {}
    const sweep = runExclusiveMemorySweep(
      () =>
        new Promise<void>((resolve) => {
          finishSweep = resolve
        })
    )
    const reading = getOrcaAppMemory(focused, t.deps)
    await Promise.resolve()
    recordSweptOrcaAppMemory(SWEPT_ORCA, indexOf(swept), T0 - 5, DAEMON_PID)
    finishSweep()
    await sweep
    await expect(reading).resolves.toEqual({
      state: 'measured',
      bytes: SWEPT_ORCA,
      collectedAt: T0 - 5
    })
    expect(t.readHelperFootprints).not.toHaveBeenCalled()
    expect(t.getAppMetrics).not.toHaveBeenCalled()
  })
})
