import { describe, expect, it } from 'vitest'
import { RelayRetrySchedule } from './relay-retry-schedule'

// random 0.999 draws just under each cap: floor(0.999 * (cap + 1)).
const nearCap = (capMs: number): number => Math.floor(0.999 * (capMs + 1))

describe('RelayRetrySchedule.nextDelayMs', () => {
  it('doubles the jitter cap per attempt up to five minutes', () => {
    const schedule = new RelayRetrySchedule(() => 0.999)
    const delays = Array.from({ length: 11 }, () => schedule.nextDelayMs())
    const caps = [1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300].map((s) => s * 1_000)
    expect(delays).toEqual(caps.map(nearCap))
  })

  it('adds the jitter on top of Retry-After so a shared Retry-After does not re-align hosts', () => {
    const early = new RelayRetrySchedule(() => 0)
    const late = new RelayRetrySchedule(() => 0.999)
    expect(early.nextDelayMs(5_000)).toBe(5_000)
    expect(late.nextDelayMs(5_000)).toBe(5_000 + nearCap(1_000))
  })

  it('widens an early cap to minCapMs and never past maxMs', () => {
    const schedule = new RelayRetrySchedule(() => 0.999)
    expect(schedule.nextDelayMs(0, undefined, 10_000)).toBe(nearCap(10_000))
    expect(schedule.nextDelayMs(0, 4_000, 10_000)).toBe(nearCap(4_000))
  })

  it('steps back to a limit without resetting the backoff below it', () => {
    const schedule = new RelayRetrySchedule(() => 0.999)
    for (let attempt = 0; attempt < 9; attempt++) {
      schedule.nextDelayMs()
    }
    schedule.limitAttempts(6)
    expect(schedule.nextDelayMs()).toBe(nearCap(64_000))
    schedule.limitAttempts(20)
    expect(schedule.nextDelayMs()).toBe(nearCap(128_000))
  })
})
