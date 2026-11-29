import { afterEach, expect, it, vi } from 'vitest'
import { watchBackgroundRun, type BackgroundRunPower } from './bot-background-run'
import { TIDY_UP_RUN_LIMIT_MS } from './bot-memory-tidy-up'
import { freeSlotPastLimit } from './bot-tidy-up-slots'

afterEach(() => {
  vi.useRealTimers()
})

it('frees a stuck run’s slot past its limit in awake time, never early for time asleep (#52673)', async () => {
  vi.useFakeTimers()
  let awake = 0
  const power = {
    settled: () => true,
    checkFullWake: async () => true,
    suspends: () => 0,
    epoch: () => 0,
    awakeNow: () => awake,
    wallNow: () => Date.now(),
    holdAwake: () => () => {}
  } satisfies BackgroundRunPower
  const release = vi.fn()
  freeSlotPastLimit(watchBackgroundRun(power, 'stuck-run'), release)
  // An hour asleep: the wall clock runs, the awake clock does not.
  await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
  expect(release).not.toHaveBeenCalled()
  awake = TIDY_UP_RUN_LIMIT_MS + 3 * 60 * 1000
  await vi.advanceTimersByTimeAsync(60 * 1000)
  expect(release).toHaveBeenCalledTimes(1)
})

it('releases at the run’s end and stops watching', async () => {
  vi.useFakeTimers()
  let awake = 0
  const power = {
    settled: () => true,
    checkFullWake: async () => true,
    suspends: () => 0,
    epoch: () => 0,
    awakeNow: () => awake,
    wallNow: () => Date.now(),
    holdAwake: () => () => {}
  } satisfies BackgroundRunPower
  const release = vi.fn()
  const end = freeSlotPastLimit(watchBackgroundRun(power, 'quick-run'), release)
  end()
  awake = TIDY_UP_RUN_LIMIT_MS * 2
  await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
  expect(release).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})
