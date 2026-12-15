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
    armWslDeferredRunningRecheck(recheck, 'orca-qa-a')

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
    armWslDeferredRunningRecheck(recheck, 'orca-qa-a')
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
    state.waiting = false
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_MAX_MS * 5)
    expect(recheck.probe).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is not postponed by refusals that arrive faster than it fires', async () => {
    const recheck = deps({ waiting: true })
    for (let i = 0; i < 5; i++) {
      armWslDeferredRunningRecheck(recheck, 'orca-qa-a')
      await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS / 5)
    }
    expect(recheck.probe).toHaveBeenCalledTimes(1)
  })

  it('brings a backed-off recheck back to the first interval on a new refusal', async () => {
    const recheck = deps({ waiting: true })
    armWslDeferredRunningRecheck(recheck, 'orca-qa-a')
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS * 3)
    expect(recheck.probe).toHaveBeenCalledTimes(2)
    // Backed off to the cap now; a newly refused distro must not wait that long.
    armWslDeferredRunningRecheck(recheck, 'orca-qa-b')
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
    expect(recheck.probe).toHaveBeenCalledTimes(3)
  })

  it('keeps the backoff when another reader of a watched distro waits, or one re-registers', async () => {
    const recheck = deps({ waiting: true })
    const probedAt: number[] = []
    recheck.probe.mockImplementation(() => {
      probedAt.push(Date.now())
      return Promise.resolve([])
    })
    const start = Date.now()
    // A new wait on the same distro every minute (a different reader, or one pruned and back).
    for (let minute = 0; minute < 12; minute++) {
      armWslDeferredRunningRecheck(recheck, minute % 2 ? 'Orca-QA-A' : 'orca-qa-a')
      await vi.advanceTimersByTimeAsync(60_000)
    }
    // One list per backoff step: 30 s, then 60 s, then every 120 s.
    expect(probedAt.map((at) => (at - start) / 1000)).toEqual([30, 90, 210, 330, 450, 570, 690])
  })

  it('restarts at the first interval for a distro first refused while a tick lists', async () => {
    const recheck = deps({ waiting: true })
    armWslDeferredRunningRecheck(recheck, 'orca-qa-a')
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS * 3)
    expect(recheck.probe).toHaveBeenCalledTimes(2)
    let listed: () => void = () => {}
    recheck.probe.mockImplementationOnce(
      () => new Promise((resolve) => (listed = () => resolve([])))
    )
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_MAX_MS)
    expect(recheck.probe).toHaveBeenCalledTimes(3)
    // Refused while that list was in flight: the list may predate the refusal.
    armWslDeferredRunningRecheck(recheck, 'orca-qa-b')
    listed()
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
    expect(recheck.probe).toHaveBeenCalledTimes(4)
  })

  it('pauses listing and pruning while no window is visible, backing off, then resumes', async () => {
    const state = { waiting: true, visible: false }
    const recheck = { ...deps(state), prune: vi.fn(() => Promise.resolve()) }
    armWslDeferredRunningRecheck(recheck, 'orca-qa-a')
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

  it('checks a distro refused again after its work drained during a list', async () => {
    const state = { waiting: true }
    const recheck = deps(state)
    // The first list sees the distro running: its waiting work drains mid-tick.
    recheck.probe.mockImplementationOnce(() => {
      state.waiting = false
      return Promise.resolve([])
    })
    armWslDeferredRunningRecheck(recheck, 'orca-qa-a')
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
    expect(recheck.probe).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    // It stops and is refused again: a fresh run, first recheck at the first interval.
    state.waiting = true
    armWslDeferredRunningRecheck(recheck, 'orca-qa-a')
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
    expect(recheck.probe).toHaveBeenCalledTimes(2)
  })
})
