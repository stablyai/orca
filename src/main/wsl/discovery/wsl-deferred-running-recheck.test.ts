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

function deps(waiting: { value: boolean }) {
  return { hasDeferredWork: () => waiting.value, probe: vi.fn(() => Promise.resolve([])) }
}

describe('the running recheck while refused work waits', () => {
  it('lists again after the first interval, then backs off to the cap', async () => {
    const waiting = { value: true }
    const recheck = deps(waiting)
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
    const waiting = { value: true }
    const recheck = deps(waiting)
    armWslDeferredRunningRecheck(recheck)
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
    waiting.value = false
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_MAX_MS * 5)
    expect(recheck.probe).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is not postponed by refusals that arrive faster than it fires', async () => {
    const recheck = deps({ value: true })
    for (let i = 0; i < 5; i++) {
      armWslDeferredRunningRecheck(recheck)
      await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS / 5)
    }
    expect(recheck.probe).toHaveBeenCalledTimes(1)
  })
})
