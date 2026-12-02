import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { holdHostSleepWatch, hostSleptSince, markHostSleep } from './host-sleep-gap'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
})

// A host with no power events (orcad) whose deadline timer fires on time after a sleep, as one
// counting sleep does: only the held tick, late on wake, sees it.
it('sees a sleep with no power event while held, and stops ticking on release', async () => {
  const release = holdHostSleepWatch()
  const mark = markHostSleep(15 * 60_000)
  await vi.advanceTimersByTimeAsync(60_000)
  vi.setSystemTime(Date.now() + 8 * 60 * 60_000)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(hostSleptSince(mark, mark.dueAt)).toBe(true)
  expect(hostSleptSince(markHostSleep(15 * 60_000))).toBe(false)
  release()
  expect(vi.getTimerCount()).toBe(0)
})

it('counts an overdue heartbeat once when the quiet clock restarts before it runs', async () => {
  const release = holdHostSleepWatch()
  const before = markHostSleep(Number.POSITIVE_INFINITY)
  vi.setSystemTime(Date.now() + 8 * 60 * 60_000)
  expect(hostSleptSince(before)).toBe(true)

  const after = markHostSleep(Number.POSITIVE_INFINITY)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(hostSleptSince(after)).toBe(false)
  release()
})
