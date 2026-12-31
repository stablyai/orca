// @vitest-environment happy-dom
// Perf contract (found in PR #71605): clocks that each count their own second share one timer. A timer per clock
// woke the window once per clock per second; one shared tick left a clock on "0s" for up to two seconds.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { subscribeWholeSeconds } from './whole-second-clock'

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.each([300, 3_000, 30_000])(
  'wakes ten times a second for %i clocks, each told once as its own second fills',
  (count) => {
    const toldAt = Array.from({ length: count }, (): number[] => [])
    const startedAt = toldAt.map((_, index) => Date.now() - ((index * 37) % 1_000))
    const stops = startedAt.map((start, index) =>
      subscribeWholeSeconds(start, () => toldAt[index]!.push((Date.now() - start) % 1_000))
    )
    const wakes = vi.spyOn(globalThis, 'setTimeout')
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(1_000)
    expect(wakes).toHaveBeenCalledTimes(10)
    // Once each, after its second is full and within a tenth of it.
    expect(toldAt.every((told) => told.length === 1 && told[0]! < 100)).toBe(true)

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(vi.getTimerCount()).toBe(0)
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(vi.getTimerCount()).toBe(1)

    stops.forEach((stop) => stop())
    expect(vi.getTimerCount()).toBe(0)
  }
)
