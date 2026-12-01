import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import { emptyMemorySnapshot } from './memory-snapshot-values'
import {
  refreshMemorySnapshotForStatusBar,
  statusBarRefreshDefaults,
  resetStatusBarRefreshForTest,
  STATUS_BAR_REFRESH_SKIPPED,
  statusBarRefreshMinAgeMs,
  type StatusBarRefreshDeps
} from './status-bar-memory-refresh'

const NOW = 10_000_000
const MIN = 60_000
const store = { getRepo: () => undefined, getWorktreeMeta: () => undefined }
const eligible = (): boolean => true
const ineligible = (): boolean => false

/** The last sweep, accepted at monotonic time `at`; its wall `collectedAt` is display only. */
function accepted(snapshot: MemorySnapshot, at: number) {
  return () => ({ snapshot, at })
}

function snapshotAt(collectedAt: number, complete = true): MemorySnapshot {
  const empty = emptyMemorySnapshot()
  return { ...empty, app: { ...empty.app, memory: 1, complete }, collectedAt }
}

function deps(overrides: Partial<StatusBarRefreshDeps> = {}) {
  const clock = { now: NOW }
  const sweep = vi.fn(() => Promise.resolve(snapshotAt(clock.now)))
  const base: StatusBarRefreshDeps = {
    now: () => clock.now,
    platform: 'darwin',
    memoryLevel: () => 'none',
    lastAccepted: () => null,
    inFlight: () => false,
    panelActive: () => false,
    sweep
  }
  return { deps: { ...base, ...overrides }, sweep, clock }
}

afterEach(() => {
  resetStatusBarRefreshForTest()
})

describe('answers (P2-2 eligibility)', () => {
  it('answers nothing, not even a cached snapshot, to a sender that is not eligible now', async () => {
    const recent = snapshotAt(NOW - 1)
    const t = deps({ lastAccepted: accepted(recent, recent.collectedAt) })
    await expect(refreshMemorySnapshotForStatusBar(store, ineligible, t.deps)).rejects.toThrow(
      STATUS_BAR_REFRESH_SKIPPED
    )
    expect(t.sweep).not.toHaveBeenCalled()
    // Nothing cached: an ineligible sender must not start the sweep it would not receive.
    const empty = deps()
    await expect(refreshMemorySnapshotForStatusBar(store, ineligible, empty.deps)).rejects.toThrow(
      STATUS_BAR_REFRESH_SKIPPED
    )
    expect(empty.sweep).not.toHaveBeenCalled()
  })

  it('withholds a joined or new sweep from a sender that lost focus while it ran', async () => {
    let focused = true
    const t = deps({
      inFlight: () => true,
      sweep: () => {
        focused = false
        return Promise.resolve(snapshotAt(NOW))
      }
    })
    await expect(refreshMemorySnapshotForStatusBar(store, () => focused, t.deps)).rejects.toThrow(
      STATUS_BAR_REFRESH_SKIPPED
    )
  })

  it('answers from any snapshot under the floor without sweeping, and joins a sweep in flight', async () => {
    const recent = snapshotAt(NOW - MIN + 1)
    const cached = deps({ lastAccepted: accepted(recent, recent.collectedAt) })
    await expect(refreshMemorySnapshotForStatusBar(store, eligible, cached.deps)).resolves.toBe(
      recent
    )
    expect(cached.sweep).not.toHaveBeenCalled()
    const joined = deps({ inFlight: () => true })
    await refreshMemorySnapshotForStatusBar(store, eligible, joined.deps)
    expect(joined.sweep).toHaveBeenCalledTimes(1)
  })

  it('starts nothing under memory pressure', async () => {
    const t = deps({ memoryLevel: () => 'moderate' })
    await expect(refreshMemorySnapshotForStatusBar(store, eligible, t.deps)).rejects.toThrow(
      STATUS_BAR_REFRESH_SKIPPED
    )
    expect(t.sweep).not.toHaveBeenCalled()
  })
})

describe('start slot (P2-1)', () => {
  it('reserves the slot before the sweep, so no second start happens inside the floor', async () => {
    const t = deps()
    const first = refreshMemorySnapshotForStatusBar(store, eligible, t.deps)
    // A second window asking before the first sweep answers, with no snapshot yet.
    await expect(refreshMemorySnapshotForStatusBar(store, eligible, t.deps)).rejects.toThrow(
      STATUS_BAR_REFRESH_SKIPPED
    )
    await first
    t.clock.now += MIN - 1
    await refreshMemorySnapshotForStatusBar(store, eligible, t.deps).catch(() => {})
    expect(t.sweep).toHaveBeenCalledTimes(1)
    t.clock.now += 1
    await refreshMemorySnapshotForStatusBar(store, eligible, t.deps)
    expect(t.sweep).toHaveBeenCalledTimes(2)
  })

  it('keeps the slot through failures and doubles it after each, up to 16 floors', async () => {
    const t = deps()
    t.sweep.mockImplementation(() => Promise.reject(new Error('ps failed')))
    const starts: number[] = []
    for (let minute = 0; minute <= 64; minute++) {
      t.clock.now = NOW + minute * MIN
      const before = t.sweep.mock.calls.length
      await refreshMemorySnapshotForStatusBar(store, eligible, t.deps).catch(() => {})
      if (t.sweep.mock.calls.length > before) {
        starts.push(minute)
      }
    }
    expect(starts).toEqual([0, 2, 6, 14, 30, 46, 62])
  })

  it('uses a 5 minute floor on Windows, where a sweep starts PowerShell', async () => {
    expect(statusBarRefreshMinAgeMs('win32')).toBe(5 * MIN)
    const recent = snapshotAt(NOW - 4 * MIN)
    const t = deps({ platform: 'win32', lastAccepted: accepted(recent, recent.collectedAt) })
    await expect(refreshMemorySnapshotForStatusBar(store, eligible, t.deps)).resolves.toBe(recent)
    expect(t.sweep).not.toHaveBeenCalled()
  })

  it('an incomplete sweep is answered but keeps the backoff going', async () => {
    const t = deps()
    t.sweep.mockImplementation(() => Promise.resolve(snapshotAt(t.clock.now, false)))
    await expect(refreshMemorySnapshotForStatusBar(store, eligible, t.deps)).resolves.toMatchObject(
      {
        app: { complete: false }
      }
    )
    t.clock.now += MIN
    await refreshMemorySnapshotForStatusBar(store, eligible, t.deps).catch(() => {})
    expect(t.sweep).toHaveBeenCalledTimes(1)
    t.clock.now += MIN
    await refreshMemorySnapshotForStatusBar(store, eligible, t.deps)
    expect(t.sweep).toHaveBeenCalledTimes(2)
  })

  it('cached and joined answers take no start', async () => {
    const recent = snapshotAt(NOW - 1)
    const cached = deps({ lastAccepted: accepted(recent, recent.collectedAt) })
    await refreshMemorySnapshotForStatusBar(store, eligible, cached.deps)
    const joined = deps({ inFlight: () => true })
    await refreshMemorySnapshotForStatusBar(store, eligible, joined.deps)
    // The slot is still free: a stale, idle state starts at once.
    const fresh = deps()
    await refreshMemorySnapshotForStatusBar(store, eligible, fresh.deps)
    expect(fresh.sweep).toHaveBeenCalledTimes(1)
  })
})

describe('Resources owns sampling (P2-4)', () => {
  it('starts nothing while any Resources view holds a lease, before its first sample or between retries', async () => {
    const old = snapshotAt(NOW - 10 * MIN)
    const leased = deps({ panelActive: () => true, lastAccepted: accepted(old, old.collectedAt) })
    await expect(refreshMemorySnapshotForStatusBar(store, eligible, leased.deps)).resolves.toBe(old)
    const firstOpen = deps({ panelActive: () => true })
    await expect(
      refreshMemorySnapshotForStatusBar(store, eligible, firstOpen.deps)
    ).rejects.toThrow(STATUS_BAR_REFRESH_SKIPPED)
    expect(leased.sweep).not.toHaveBeenCalled()
    expect(firstOpen.sweep).not.toHaveBeenCalled()
  })

  it('a partial last sweep does not stand in for a new one', async () => {
    const partial = snapshotAt(NOW - 1, false)
    const t = deps({ lastAccepted: accepted(partial, NOW - 1) })
    await refreshMemorySnapshotForStatusBar(store, eligible, t.deps)
    expect(t.sweep).toHaveBeenCalledTimes(1)
  })
})

describe('elapsed time, not the wall clock (C1-01)', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  /** The module's own clock, with the collector and pressure stubbed: wall and monotonic time move apart. */
  function realClock() {
    let mono = 1_000_000
    vi.spyOn(performance, 'now').mockImplementation(() => mono)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.UTC(2026, 10, 30, 12))
    let last: { snapshot: MemorySnapshot; at: number } | null = null
    const sweep = vi.fn(() => {
      const snapshot = snapshotAt(Date.now())
      last = { snapshot, at: performance.now() }
      return Promise.resolve(snapshot)
    })
    const deps: StatusBarRefreshDeps = {
      ...statusBarRefreshDefaults,
      platform: 'darwin',
      memoryLevel: () => 'none',
      inFlight: () => false,
      panelActive: () => false,
      lastAccepted: () => last,
      sweep
    }
    return {
      deps,
      sweep,
      elapse: (ms: number) => {
        mono += ms
      }
    }
  }

  it('a wall clock step forward admits no second start and keeps the cache', async () => {
    const t = realClock()
    const first = await refreshMemorySnapshotForStatusBar(store, eligible, t.deps)
    // The wall clock jumps an hour ahead; one real second passed.
    vi.setSystemTime(Date.UTC(2026, 10, 30, 13))
    t.elapse(1_000)
    await expect(refreshMemorySnapshotForStatusBar(store, eligible, t.deps)).resolves.toBe(first)
    expect(t.sweep).toHaveBeenCalledTimes(1)
  })

  it('a wall clock step back does not stall the next start past the real floor', async () => {
    const t = realClock()
    await refreshMemorySnapshotForStatusBar(store, eligible, t.deps)
    vi.setSystemTime(Date.UTC(2026, 10, 30, 11))
    t.elapse(MIN)
    await refreshMemorySnapshotForStatusBar(store, eligible, t.deps)
    expect(t.sweep).toHaveBeenCalledTimes(2)
  })
})
