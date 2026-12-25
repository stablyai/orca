import { afterEach, expect, it, vi } from 'vitest'
import type { BackgroundRunPower } from './automations/bot-background-run'
import { TIDY_UP_RUN_LIMIT_MS } from './bot-memory-tidy-up'
import { TidyUpReads } from './bot-tidy-up-slots'

afterEach(() => {
  vi.useRealTimers()
})

it('cuts off a stuck read past its limit in awake time, never early for time asleep (#52673)', async () => {
  vi.useFakeTimers()
  let awake = 0
  const reads = new TidyUpReads(
    { awakeNow: () => awake } satisfies Pick<BackgroundRunPower, 'awakeNow'>,
    TIDY_UP_RUN_LIMIT_MS
  )
  const outcome = vi.fn()
  reads.read(new Promise(() => {})).then(outcome, outcome)
  // An hour asleep: the wall clock runs, the awake clock does not.
  await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
  expect(outcome).not.toHaveBeenCalled()
  awake = TIDY_UP_RUN_LIMIT_MS + 1
  await vi.advanceTimersByTimeAsync(60 * 1000)
  expect(outcome).toHaveBeenCalledWith(expect.any(Error))
  expect(reads.timedOut()).toBe(true)
  await expect(reads.read(Promise.resolve('late'))).rejects.toThrow()
})

it('stops watching once its reads are done', async () => {
  vi.useFakeTimers()
  let awake = 0
  const reads = new TidyUpReads({ awakeNow: () => awake }, TIDY_UP_RUN_LIMIT_MS)
  await expect(reads.read(Promise.resolve('memory'))).resolves.toBe('memory')
  reads.end()
  awake = TIDY_UP_RUN_LIMIT_MS * 2
  await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
  expect(reads.timedOut()).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})
