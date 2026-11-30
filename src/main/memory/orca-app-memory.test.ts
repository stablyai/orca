import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppProcessMetric } from '../../shared/app-lifecycle/app-environment'
import { bucketElectronMetrics } from './electron-app-metrics'
import {
  getOrcaAppMemory,
  ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS,
  readOrcaAppMemory,
  recordSweptOrcaAppMemory,
  resetOrcaAppMemoryForTest,
  type OrcaAppMemoryDeps
} from './orca-app-memory'
import type { ProcIndex } from './process-index'

const MB = 1024 * 1024
const DAEMON_PID = 50
// Electron reports KiB; on macOS that is resident size, larger than the footprint the panel shows.
const metrics: AppProcessMetric[] = [
  { pid: 10, type: 'Browser', memory: { workingSetSize: 500 * 1024 } },
  { pid: 20, type: 'Tab', memory: { workingSetSize: 900 * 1024 } },
  { pid: 30, type: 'Tab', memory: { workingSetSize: 1500 * 1024 } },
  { pid: 40, type: 'GPU', memory: { workingSetSize: 300 * 1024 } }
]
const browserPids: ReadonlySet<number> = new Set([30])
const env = { getAppMetrics: () => metrics, getBrowserRendererPids: () => browserPids }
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

function deps(
  overrides: Partial<OrcaAppMemoryDeps> = {}
): OrcaAppMemoryDeps & { now: () => number } {
  return {
    env: () => env,
    platform: 'darwin',
    now: () => 1_000_000,
    memoryLevel: () => 'none',
    daemonPid: () => DAEMON_PID,
    readHelperFootprints: vi.fn(() => Promise.resolve(swept)),
    readLinuxRss: vi.fn(() => Promise.resolve(100 * MB)),
    ...overrides
  }
}

afterEach(() => {
  resetOrcaAppMemoryForTest()
})

describe('readOrcaAppMemory', () => {
  it('is the panel’s Orca owner: no embedded browser pages, plus the daemon, host values first', () => {
    const index = indexOf(swept)
    const bytes = readOrcaAppMemory(env, index, DAEMON_PID)
    expect(bytes).toBe((400 + 700 + 200 + 100) * MB)
    expect(bytes).toBe(bucketElectronMetrics(metrics, index, browserPids, DAEMON_PID).app.memory)
  })
})

describe('getOrcaAppMemory', () => {
  it('a closed read on macOS equals the panel sweep for the same footprints', async () => {
    const sweepBytes = (400 + 700 + 200 + 100) * MB
    await expect(getOrcaAppMemory(true, deps())).resolves.toBe(sweepBytes)
  })

  it('on Linux and Windows uses Electron’s own counters plus the daemon', async () => {
    const electronBytes = (500 + 900 + 300) * MB
    await expect(getOrcaAppMemory(true, deps({ platform: 'linux' }))).resolves.toBe(
      electronBytes + 100 * MB
    )
    resetOrcaAppMemoryForTest()
    recordSweptOrcaAppMemory(1, indexOf(new Map([[DAEMON_PID, 80 * MB]])), 0, DAEMON_PID)
    await expect(getOrcaAppMemory(true, deps({ platform: 'win32' }))).resolves.toBe(
      electronBytes + 80 * MB
    )
  })

  it('returns the last sweep without reading again for 2 minutes', async () => {
    let now = 1_000_000
    const d = deps({ now: () => now })
    recordSweptOrcaAppMemory(1234 * MB, indexOf(swept), now, DAEMON_PID)
    now += ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS - 1
    await expect(getOrcaAppMemory(true, d)).resolves.toBe(1234 * MB)
    expect(d.readHelperFootprints).not.toHaveBeenCalled()
    now += 1
    await getOrcaAppMemory(true, d)
    expect(d.readHelperFootprints).toHaveBeenCalledTimes(1)
  })

  it('never starts the helper for an unfocused window or under memory pressure', async () => {
    const d = deps()
    await expect(getOrcaAppMemory(false, d)).resolves.toBeNull()
    await getOrcaAppMemory(true, deps({ ...d, memoryLevel: () => 'moderate' }))
    expect(d.readHelperFootprints).not.toHaveBeenCalled()
  })

  it('keeps one helper run in flight and at most one per 2 minutes, failures included', async () => {
    let now = 1_000_000
    let finish: (value: ReadonlyMap<number, number> | null) => void = () => {}
    const readHelperFootprints = vi.fn(
      () =>
        new Promise<ReadonlyMap<number, number> | null>((resolve) => {
          finish = resolve
        })
    )
    const d = deps({ now: () => now, readHelperFootprints })
    const first = getOrcaAppMemory(true, d)
    const second = getOrcaAppMemory(true, d)
    expect(readHelperFootprints).toHaveBeenCalledTimes(1)
    finish(null)
    await expect(first).resolves.toBeNull()
    await expect(second).resolves.toBeNull()
    now += ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS - 1
    await getOrcaAppMemory(true, d)
    expect(readHelperFootprints).toHaveBeenCalledTimes(1)
  })

  it('keeps the last value when the helper is unavailable rather than showing resident size', async () => {
    let now = 1_000_000
    recordSweptOrcaAppMemory(1234 * MB, indexOf(swept), now, DAEMON_PID)
    now += ORCA_APP_MEMORY_MIN_READ_INTERVAL_MS
    const d = deps({ now: () => now, readHelperFootprints: vi.fn(() => Promise.resolve(null)) })
    await expect(getOrcaAppMemory(true, d)).resolves.toBe(1234 * MB)
  })
})
