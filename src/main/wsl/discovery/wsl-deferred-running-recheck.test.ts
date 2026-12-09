import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  armWslDeferredRunningRecheck,
  disposeWslDeferredRunningRecheck,
  WSL_DEFERRED_RECHECK_FIRST_MS,
  WSL_DEFERRED_RECHECK_MAX_MS
} from './wsl-deferred-running-recheck'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  disposeWslDeferredRunningRecheck()
  vi.useRealTimers()
})

function deps(state: { waiting: boolean; visible?: boolean }) {
  return {
    hasDeferredWork: () => state.waiting,
    canProbe: () => state.visible ?? true,
    probe: vi.fn(() => Promise.resolve([]))
  }
}

describe('the running recheck while refused work waits', () => {
  it('lists again after the first interval, then backs off to the cap', async () => {
    const recheck = deps({ waiting: true })
    armWslDeferredRunningRecheck(recheck)

    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS - 1)
    expect(recheck.probe).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(recheck.probe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS * 2)
    expect(recheck.probe).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_MAX_MS)
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_MAX_MS)
    expect(recheck.probe).toHaveBeenCalledTimes(4)
  })

  it('stops once nothing waits', async () => {
    const state = { waiting: true }
    const recheck = deps(state)
    armWslDeferredRunningRecheck(recheck)
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
    state.waiting = false
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_MAX_MS * 5)
    expect(recheck.probe).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is not postponed by refusals that arrive faster than it fires', async () => {
    const recheck = deps({ waiting: true })
    for (let i = 0; i < 5; i++) {
      armWslDeferredRunningRecheck(recheck)
      await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS / 5)
    }
    expect(recheck.probe).toHaveBeenCalledTimes(1)
  })

  it('brings a backed-off recheck back to the first interval on a new refusal', async () => {
    const recheck = deps({ waiting: true })
    armWslDeferredRunningRecheck(recheck)
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS * 3)
    expect(recheck.probe).toHaveBeenCalledTimes(2)
    // Backed off to the cap now; a new refusal must not wait that long.
    armWslDeferredRunningRecheck(recheck)
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
    expect(recheck.probe).toHaveBeenCalledTimes(3)
  })

  it('pauses listing and pruning while no window is visible, backing off, then resumes', async () => {
    const state = { waiting: true, visible: false }
    const recheck = { ...deps(state), prune: vi.fn(() => Promise.resolve()) }
    armWslDeferredRunningRecheck(recheck)
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_MAX_MS * 3)
    expect(recheck.probe).not.toHaveBeenCalled()
    // No registry read while hidden either, and ticks back off to the cap.
    expect(recheck.prune).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    state.visible = true
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_MAX_MS)
    expect(recheck.probe).toHaveBeenCalledTimes(1)
    expect(recheck.prune).toHaveBeenCalledTimes(1)
  })
})
