// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemorySnapshot } from '../../../../../shared/diagnostics/process-stats-types'
import {
  STATUS_BAR_MEMORY_FUTURE_SKEW_MS,
  STATUS_BAR_MEMORY_MAX_AGE_MS
} from '../../../../../shared/diagnostics/status-bar-memory-settings'
import {
  STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS,
  STATUS_BAR_ORCA_MEMORY_REFRESH_DUE_MS,
  useStatusBarOrcaMemory,
  type OrcaMemorySample
} from './use-status-bar-orca-memory'
import {
  advanceFakeTime,
  installFakeSnapshotApi,
  snapshotOf
} from './status-bar-orca-memory-fake-api'

const GB = 1024 * 1024 * 1024
let api: ReturnType<typeof installFakeSnapshotApi>
let answer: () => Promise<MemorySnapshot>

type Props = { enabled: boolean; sample: OrcaMemorySample | null }
type Result = ReturnType<typeof useStatusBarOrcaMemory>

function sampleOf(snapshot: MemorySnapshot): OrcaMemorySample {
  return { bytes: snapshot.app.memory, sampledAt: snapshot.collectedAt, complete: true }
}

/** The hook as the controller mounts it, with the store reduced to the props it passes. */
function mount(initial: Props) {
  const onSnapshot = vi.fn()
  const hook = renderHook<Result, Props>(
    (props) => useStatusBarOrcaMemory({ ...props, onSnapshot }),
    { initialProps: initial }
  )
  return { hook, onSnapshot }
}

/** Minute by minute, so the hook re-renders between timers as it does outside a test's act. */
async function advanceByMinutes(minutes: number): Promise<void> {
  for (let i = 0; i < minutes; i++) {
    await advanceFakeTime(60_000)
  }
}

async function focus(): Promise<void> {
  await advanceFakeTime()
  act(() => api.setActive(true))
  await advanceFakeTime()
}

beforeEach(() => {
  vi.useFakeTimers()
  answer = () => Promise.resolve(snapshotOf(2 * GB))
  api = installFakeSnapshotApi(() => answer())
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('validity', () => {
  it('shows the snapshot’s Orca figure only when complete and above 0', () => {
    const now = Date.now()
    const show = (sample: OrcaMemorySample | null) =>
      mount({ enabled: true, sample }).hook.result.current.label
    expect(show({ bytes: 1.1 * GB, sampledAt: now, complete: true })).toBe('1.1 GB')
    expect(show({ bytes: 0, sampledAt: now, complete: true })).toBeNull()
    expect(show(null)).toBeNull()
    // A sweep with a missing row or an RSS stand-in is not shown, though the panel shows its estimate.
    expect(show({ bytes: GB, sampledAt: now, complete: false })).toBeNull()
  })

  it('a sample already older than 10 minutes shows nothing once its age-out fires', async () => {
    // A fresh sweep that reused an old footprint sample is as old as that sample.
    const old = {
      bytes: GB,
      sampledAt: Date.now() - STATUS_BAR_MEMORY_MAX_AGE_MS - 1,
      complete: true
    }
    const { hook } = mount({ enabled: true, sample: old })
    await advanceFakeTime()
    expect(hook.result.current.label).toBeNull()
  })

  it('turned off, or on the web client, it subscribes, reads and arms nothing', async () => {
    const { hook } = mount({ enabled: false, sample: sampleOf(snapshotOf(GB)) })
    await advanceFakeTime(STATUS_BAR_MEMORY_MAX_AGE_MS * 2)
    expect(hook.result.current.label).toBeNull()
    expect(api.activeListeners).toBe(0)
    expect(api.reads).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('cadence', () => {
  it('asks the panel’s snapshot path when the window gains focus, once per event gap', async () => {
    const { onSnapshot } = mount({ enabled: true, sample: null })
    await focus()
    expect(api.reads).toHaveBeenCalledTimes(1)
    expect(api.reads).toHaveBeenCalledWith({ statusBarRefresh: true })
    expect(onSnapshot).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 10; i++) {
      act(() => api.setActive(false))
      act(() => api.setActive(true))
      await advanceFakeTime(500)
    }
    expect(api.reads).toHaveBeenCalledTimes(1)
    act(() => api.setActive(false))
    await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS)
    act(() => api.setActive(true))
    await advanceFakeTime()
    expect(api.reads).toHaveBeenCalledTimes(2)
  })

  it('a tooltip asks only while the window is active', async () => {
    const { hook } = mount({ enabled: true, sample: null })
    await advanceFakeTime()
    act(() => hook.result.current.onLookedAt())
    expect(api.reads).not.toHaveBeenCalled()
    act(() => api.setActive(true))
    await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS)
    act(() => hook.result.current.onLookedAt())
    expect(api.reads).toHaveBeenCalledTimes(2)
  })

  it('an active window reaches the 10-minute hide, then shows the newer sample its refresh brought', async () => {
    const first = snapshotOf(GB)
    // Every refresh until the hide answers with the same cached sweep, so nothing newer arrives.
    answer = () => Promise.resolve(first)
    const { hook, onSnapshot } = mount({ enabled: true, sample: sampleOf(first) })
    await focus()
    await advanceByMinutes(9)
    expect(hook.result.current.label).toBe('1.0 GB')
    const newer = snapshotOf(1.3 * GB, first.collectedAt + STATUS_BAR_MEMORY_MAX_AGE_MS)
    answer = () => Promise.resolve(newer)
    await advanceByMinutes(1)
    // The 10-minute transition itself: the figure is hidden, and the refresh it sent got the newer one.
    expect(hook.result.current.label).toBeNull()
    expect(onSnapshot).toHaveBeenLastCalledWith(newer)
    hook.rerender({ enabled: true, sample: sampleOf(newer) })
    expect(hook.result.current.label).toBe('1.3 GB')
  })

  it('refocusing with a due reading sends exactly one request', async () => {
    const { hook } = mount({ enabled: true, sample: sampleOf(snapshotOf(GB)) })
    await focus()
    expect(api.reads).toHaveBeenCalledTimes(1)
    act(() => api.setActive(false))
    await advanceByMinutes(3)
    expect(api.reads).toHaveBeenCalledTimes(1)
    // Back with a reading 3 minutes old: the focus request is the one request.
    act(() => api.setActive(true))
    await advanceFakeTime()
    expect(api.reads).toHaveBeenCalledTimes(2)
    await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS)
    expect(api.reads).toHaveBeenCalledTimes(2)
    expect(hook.result.current.label).toBe('1.0 GB')
  })

  it('an overdue due timer after a sleep sends one request, then hides without a second', async () => {
    const { hook } = mount({ enabled: true, sample: sampleOf(snapshotOf(GB)) })
    await focus()
    expect(api.reads).toHaveBeenCalledTimes(1)
    // The machine sleeps with the window focused: the wall clock moves 12 minutes, timers don't run.
    vi.setSystemTime(Date.now() + 12 * 60_000)
    // On wake the 2-minute due timer fires late, past the 10-minute hide.
    await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_REFRESH_DUE_MS)
    await advanceFakeTime()
    expect(api.reads).toHaveBeenCalledTimes(2)
    expect(hook.result.current.label).toBeNull()
  })

  it.each([
    [
      'a hover',
      (hook: { result: { current: Result } }) => {
        act(() => hook.result.current.onLookedAt())
      }
    ],
    [
      'a refocus',
      () => {
        act(() => api.setActive(false))
        act(() => api.setActive(true))
      }
    ]
  ])(
    '%s 20 s before the armed due time moves the due request to 60 s after it',
    async (_kind, lookAgain) => {
      const shown = snapshotOf(GB)
      // Answered from main's cache: the reading stays the same.
      answer = () => Promise.resolve(shown)
      const { hook } = mount({ enabled: true, sample: sampleOf(shown) })
      await focus()
      expect(api.reads).toHaveBeenCalledTimes(1)
      // The due timer is armed for 2:00; at 1:40 the user looks again.
      await advanceFakeTime(100_000)
      lookAgain(hook)
      await advanceFakeTime()
      expect(api.reads).toHaveBeenCalledTimes(2)
      // At 2:00 the armed timer fires but the live deadline is now 2:40: nothing sent.
      await advanceFakeTime(20_000)
      await advanceFakeTime(39_000)
      expect(api.reads).toHaveBeenCalledTimes(2)
      await advanceFakeTime(1_000)
      expect(api.reads).toHaveBeenCalledTimes(3)
      expect(hook.result.current.label).toBe('1.0 GB')
    }
  )

  it('waking after the hide sends exactly one request, and the figure stays hidden', async () => {
    const { hook } = mount({ enabled: true, sample: sampleOf(snapshotOf(GB)) })
    await focus()
    act(() => api.setActive(false))
    await advanceByMinutes(12)
    expect(hook.result.current.label).toBeNull()
    act(() => api.setActive(true))
    await advanceFakeTime()
    expect(api.reads).toHaveBeenCalledTimes(2)
    expect(hook.result.current.label).toBeNull()
  })

  it('at age-out an inactive window asks nothing and hides the figure', async () => {
    const { hook } = mount({ enabled: true, sample: sampleOf(snapshotOf(GB)) })
    await advanceFakeTime(STATUS_BAR_MEMORY_MAX_AGE_MS - 1)
    expect(hook.result.current.label).toBe('1.0 GB')
    await advanceFakeTime(1)
    expect(hook.result.current.label).toBeNull()
    expect(api.reads).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a failed or skipped refresh keeps the shown sample until it ages out', async () => {
    answer = () => Promise.reject(new Error('status_bar_refresh_skipped'))
    const { hook, onSnapshot } = mount({ enabled: true, sample: sampleOf(snapshotOf(GB)) })
    await focus()
    expect(onSnapshot).not.toHaveBeenCalled()
    expect(hook.result.current.label).toBe('1.0 GB')
    await advanceByMinutes(10)
    expect(hook.result.current.label).toBeNull()
  })

  it('drops an answer that arrives after the figure was turned off', async () => {
    let resolve: (snapshot: MemorySnapshot) => void = () => {}
    answer = () =>
      new Promise((done) => {
        resolve = done
      })
    const { hook, onSnapshot } = mount({ enabled: true, sample: null })
    await focus()
    hook.rerender({ enabled: false, sample: null })
    await act(async () => resolve(snapshotOf(GB)))
    expect(onSnapshot).not.toHaveBeenCalled()
  })

  it('hides at age-out at once, even while the refresh it starts is pending', async () => {
    answer = () => new Promise(() => {})
    const { hook } = mount({ enabled: true, sample: sampleOf(snapshotOf(GB)) })
    await focus()
    await advanceByMinutes(10)
    // The 2-minute due refresh never answers; the hide still lands at 10 minutes.
    expect(hook.result.current.label).toBeNull()
  })

  it('a newer partial sweep does not blank a complete sample that is still valid', () => {
    const now = Date.now()
    const { hook } = mount({
      enabled: true,
      sample: { bytes: GB, sampledAt: now - 1_000, complete: true }
    })
    hook.rerender({ enabled: true, sample: { bytes: 5 * GB, sampledAt: now, complete: false } })
    expect(hook.result.current.label).toBe('1.0 GB')
  })

  it('an already expired reading is never in the first rendered result', () => {
    const old = {
      bytes: GB,
      sampledAt: Date.now() - STATUS_BAR_MEMORY_MAX_AGE_MS - 1,
      complete: true
    }
    const { hook } = mount({ enabled: true, sample: old })
    expect(hook.result.current.label).toBeNull()
  })

  it('keeps the freshest source reading even when an older one arrives in a newer sweep', () => {
    const now = Date.now()
    const { hook } = mount({
      enabled: true,
      sample: { bytes: GB, sampledAt: now - 1_000, complete: true }
    })
    // A later sweep that reused an older footprint sample.
    hook.rerender({
      enabled: true,
      sample: { bytes: 3 * GB, sampledAt: now - 9_000, complete: true }
    })
    expect(hook.result.current.label).toBe('1.0 GB')
  })

  it('a reading stamped in the future (the clock went back) is hidden and refreshed', async () => {
    const future = {
      bytes: GB,
      sampledAt: Date.now() + STATUS_BAR_MEMORY_FUTURE_SKEW_MS + 1_000,
      complete: true
    }
    const { hook } = mount({ enabled: true, sample: future })
    await focus()
    expect(hook.result.current.label).toBeNull()
    await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS)
    expect(api.reads).toHaveBeenCalled()
  })

  it('focus and hover retries follow elapsed time, not a wall clock that went back', async () => {
    const { hook } = mount({ enabled: true, sample: null })
    await focus()
    expect(api.reads).toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() - 3_600_000)
    await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_EVENT_GAP_MS)
    act(() => hook.result.current.onLookedAt())
    expect(api.reads).toHaveBeenCalledTimes(2)
  })

  it('a focused window refreshes a reading once it is 2 minutes old', async () => {
    const shown = snapshotOf(GB)
    const { hook } = mount({ enabled: true, sample: sampleOf(shown) })
    await focus()
    expect(api.reads).toHaveBeenCalledTimes(1)
    await advanceFakeTime(STATUS_BAR_ORCA_MEMORY_REFRESH_DUE_MS - 1_000)
    expect(api.reads).toHaveBeenCalledTimes(1)
    await advanceFakeTime(1_000)
    expect(api.reads).toHaveBeenCalledTimes(2)
    expect(hook.result.current.label).toBe('1.0 GB')
  })

  it('a blurred window refreshes nothing, and still hides at 10 minutes', async () => {
    const { hook } = mount({ enabled: true, sample: sampleOf(snapshotOf(GB)) })
    await advanceByMinutes(9)
    expect(api.reads).not.toHaveBeenCalled()
    expect(hook.result.current.label).toBe('1.0 GB')
    await advanceByMinutes(1)
    expect(api.reads).not.toHaveBeenCalled()
    expect(hook.result.current.label).toBeNull()
  })

  it('refreshes that bring nothing newer retry at most once a minute until the hide', async () => {
    answer = () => Promise.reject(new Error('status_bar_refresh_skipped'))
    const { hook } = mount({ enabled: true, sample: sampleOf(snapshotOf(GB)) })
    await focus()
    const afterFocus = api.reads.mock.calls.length
    // From the 2-minute mark to just before the 10-minute hide: due at 2, 3, ... 9 minutes.
    await advanceByMinutes(9)
    const dueReads = api.reads.mock.calls.length - afterFocus
    expect(dueReads).toBeGreaterThanOrEqual(7)
    expect(dueReads).toBeLessThanOrEqual(8)
    expect(hook.result.current.label).toBe('1.0 GB')
    await advanceByMinutes(1)
    expect(hook.result.current.label).toBeNull()
  })
})
