import { describe, expect, it } from 'vitest'
import { claudeLimitLine } from './claude-limit-line'

describe('claudeLimitLine', () => {
  it('rolls year-less reset dates across a December-to-January year boundary', () => {
    const now = Date.UTC(2026, 11, 30, 12, 0)
    expect(
      claudeLimitLine("You've hit your weekly limit · resets Jan 3, 3pm (UTC)", now)
    ).toEqual({
      window: 'weekly',
      resetsAt: Date.UTC(2027, 0, 3, 15, 0)
    })
  })

  it('rejects out-of-range 12-hour clock values and impossible calendar dates', () => {
    const now = Date.UTC(2026, 1, 20, 12, 0)
    expect(
      claudeLimitLine("You've hit your session limit · resets 13pm (UTC)", now)
    ).toEqual({ window: 'session' })
    expect(
      claudeLimitLine("You've hit your session limit · resets 0am (UTC)", now)
    ).toEqual({ window: 'session' })
    expect(
      claudeLimitLine("You've hit your weekly limit · resets Feb 30, 3pm (UTC)", now)
    ).toEqual({ window: 'weekly' })
    expect(
      claudeLimitLine("You've hit your weekly limit · resets Feb 29, 2026, 3pm (UTC)", now)
    ).toEqual({ window: 'weekly' })
  })

  it('preserves standard 12am/12pm and explicit-year reset parsing', () => {
    const now = Date.UTC(2026, 10, 15, 10, 0)
    expect(
      claudeLimitLine("You've hit your session limit · resets 12pm (UTC)", now)
    ).toEqual({
      window: 'session',
      resetsAt: Date.UTC(2026, 10, 15, 12, 0)
    })
    expect(
      claudeLimitLine("You've hit your session limit · resets 12am (UTC)", now)
    ).toEqual({
      window: 'session',
      resetsAt: Date.UTC(2026, 10, 16, 0, 0)
    })
    expect(
      claudeLimitLine("You've hit your weekly limit · resets Nov 20, 2026, 3:30pm (UTC)", now)
    ).toEqual({
      window: 'weekly',
      resetsAt: Date.UTC(2026, 10, 20, 15, 30)
    })
  })
})
