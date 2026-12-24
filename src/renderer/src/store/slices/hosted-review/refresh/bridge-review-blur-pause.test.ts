import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createVisibleHostedReviewRefreshScheduler,
  type VisibleHostedReviewRefreshTarget
} from './visible-hosted-review-refresh-scheduler'
import { isBridgeReviewRepo, pauseBridgeTargetsWhileBlurred } from './bridge-review-blur-pause'

afterEach(() => {
  vi.useRealTimers()
})

function polled(key: string, bridge: boolean, reads: string[]): VisibleHostedReviewRefreshTarget {
  return {
    key,
    revision: key,
    fetchedAt: Date.now(),
    intervalMs: 60_000,
    selected: false,
    bridge,
    refresh: async () => {
      reads.push(key)
      return true
    }
  }
}

describe('bridge review polling while the window is unfocused (#53572)', () => {
  it('pauses bridge polls on blur, keeps others polling, and reads each bridge row once on refocus', async () => {
    vi.useFakeTimers()
    const reads: string[] = []
    const inner = createVisibleHostedReviewRefreshScheduler()
    inner.setVisible(true)
    const scheduler = pauseBridgeTargetsWhileBlurred(inner)
    const bridgeKeys = ['bridge-1', 'bridge-2', 'bridge-3', 'bridge-4']
    scheduler.update([
      ...bridgeKeys.map((key) => polled(key, true, reads)),
      polled('native', false, reads)
    ])
    scheduler.setFocused(false)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(reads.filter((key) => key.startsWith('bridge'))).toEqual([])
    expect(reads.filter((key) => key === 'native').length).toBeGreaterThanOrEqual(5)

    reads.length = 0
    scheduler.setFocused(true)
    await vi.advanceTimersByTimeAsync(1_000)
    inner.dispose()
    expect(reads.filter((key) => key.startsWith('bridge')).sort()).toEqual(bridgeKeys)
  })

  it('never reads an untimed bridge row (settled, or PR Updates Off) across blur/focus cycles', async () => {
    vi.useFakeTimers()
    const reads: string[] = []
    const inner = createVisibleHostedReviewRefreshScheduler()
    inner.setVisible(true)
    const scheduler = pauseBridgeTargetsWhileBlurred(inner)
    const settled = { ...polled('settled', true, reads), intervalMs: null }
    const off = {
      ...polled('off', true, reads),
      intervalMs: null,
      foregroundIntervalMs: 120_000,
      cadence: 'off' as const
    }
    scheduler.update([settled, off])
    for (let cycle = 0; cycle < 10; cycle++) {
      scheduler.setFocused(false)
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      scheduler.setFocused(true)
      await vi.advanceTimersByTimeAsync(1_000)
    }
    inner.dispose()
    expect(reads).toEqual([])
  })

  it('does not read a bridge row on refocus before its interval has elapsed', async () => {
    vi.useFakeTimers()
    const reads: string[] = []
    const inner = createVisibleHostedReviewRefreshScheduler()
    inner.setVisible(true)
    const scheduler = pauseBridgeTargetsWhileBlurred(inner)
    scheduler.update([polled('bridge', true, reads)])
    scheduler.setFocused(false)
    await vi.advanceTimersByTimeAsync(10_000)
    scheduler.setFocused(true)
    await vi.advanceTimersByTimeAsync(1_000)
    inner.dispose()
    expect(reads).toEqual([])
  })

  it('treats only local repos at a WSL UNC path as bridge repos', () => {
    expect(isBridgeReviewRepo({ path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo' })).toBe(true)
    expect(isBridgeReviewRepo({ path: '\\\\wsl$\\Ubuntu\\home\\me\\repo' })).toBe(true)
    expect(isBridgeReviewRepo({ path: 'C:\\repo' })).toBe(false)
    expect(
      isBridgeReviewRepo({
        path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo',
        executionHostId: 'runtime:wsl-ubuntu'
      })
    ).toBe(false)
  })
})
