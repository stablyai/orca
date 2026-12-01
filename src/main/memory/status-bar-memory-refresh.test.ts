import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import { emptyMemorySnapshot } from './memory-snapshot-values'
import {
  refreshMemorySnapshotForStatusBar,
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

function snapshotAt(collectedAt: number): MemorySnapshot {
  return { ...emptyMemorySnapshot(), collectedAt }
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
    const t = deps({ lastAccepted: () => recent })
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
    const cached = deps({ lastAccepted: () => recent })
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
    const t = deps({ platform: 'win32', lastAccepted: () => recent })
    await expect(refreshMemorySnapshotForStatusBar(store, eligible, t.deps)).resolves.toBe(recent)
    expect(t.sweep).not.toHaveBeenCalled()
  })
})
