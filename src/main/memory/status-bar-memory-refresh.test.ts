import { describe, expect, it, vi } from 'vitest'
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import { emptyMemorySnapshot } from './memory-snapshot-values'
import {
  refreshMemorySnapshotForStatusBar,
  STATUS_BAR_REFRESH_SKIPPED,
  statusBarRefreshMinAgeMs,
  type StatusBarRefreshDeps
} from './status-bar-memory-refresh'

const NOW = 10_000_000
const store = { getRepo: () => undefined, getWorktreeMeta: () => undefined }

function snapshotAt(collectedAt: number): MemorySnapshot {
  return { ...emptyMemorySnapshot(), collectedAt }
}

function deps(overrides: Partial<StatusBarRefreshDeps> = {}) {
  const swept = snapshotAt(NOW)
  const sweep = vi.fn(() => Promise.resolve(swept))
  const base: StatusBarRefreshDeps = {
    now: () => NOW,
    platform: 'darwin',
    memoryLevel: () => 'none',
    lastAccepted: () => null,
    inFlight: () => false,
    sweep
  }
  return { deps: { ...base, ...overrides }, sweep, swept }
}

describe('refreshMemorySnapshotForStatusBar', () => {
  it('answers from any snapshot under 60 s old without sweeping', async () => {
    const recent = snapshotAt(NOW - 59_999)
    const t = deps({ lastAccepted: () => recent })
    await expect(refreshMemorySnapshotForStatusBar(store, true, t.deps)).resolves.toBe(recent)
    expect(t.sweep).not.toHaveBeenCalled()
  })

  it('sweeps an active window once the last snapshot is 60 s old, adding no history point', async () => {
    const t = deps({ lastAccepted: () => snapshotAt(NOW - 60_000) })
    await expect(refreshMemorySnapshotForStatusBar(store, true, t.deps)).resolves.toBe(t.swept)
    expect(t.sweep).toHaveBeenCalledTimes(1)
  })

  it('waits 5 minutes on Windows, where a sweep starts PowerShell', async () => {
    expect(statusBarRefreshMinAgeMs('win32')).toBe(5 * 60_000)
    const recent = snapshotAt(NOW - 4 * 60_000)
    const t = deps({ platform: 'win32', lastAccepted: () => recent })
    await expect(refreshMemorySnapshotForStatusBar(store, true, t.deps)).resolves.toBe(recent)
    expect(t.sweep).not.toHaveBeenCalled()
  })

  it('joins a sweep in flight instead of starting another', async () => {
    const t = deps({ inFlight: () => true })
    await refreshMemorySnapshotForStatusBar(store, false, t.deps)
    expect(t.sweep).toHaveBeenCalledTimes(1)
  })

  it('starts no sweep for an inactive window or under memory pressure', async () => {
    const old = snapshotAt(NOW - 10 * 60_000)
    const inactive = deps({ lastAccepted: () => old })
    await expect(refreshMemorySnapshotForStatusBar(store, false, inactive.deps)).resolves.toBe(old)
    const pressured = deps({ memoryLevel: () => 'moderate' })
    await expect(refreshMemorySnapshotForStatusBar(store, true, pressured.deps)).rejects.toThrow(
      STATUS_BAR_REFRESH_SKIPPED
    )
    expect(inactive.sweep).not.toHaveBeenCalled()
    expect(pressured.sweep).not.toHaveBeenCalled()
  })

  it('a failed sweep rejects rather than answering with an empty snapshot', async () => {
    const t = deps({ sweep: () => Promise.reject(new Error('ps failed')) })
    await expect(refreshMemorySnapshotForStatusBar(store, true, t.deps)).rejects.toThrow(
      'ps failed'
    )
  })
})
