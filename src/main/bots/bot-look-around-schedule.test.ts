import { describe, expect, it } from 'vitest'
import { LOOK_AROUND_DEFAULTS } from '../../shared/bots/bot-look-around'
import { EMPTY_BOT_LOOK } from './bot-look-around-state'
import { lookAroundDueAt, lookAroundNextAt } from './bot-look-around-schedule'

const at = (hour: number, minute = 0): number => new Date(2026, 11, 2, hour, minute).getTime()

describe('lookAroundNextAt', () => {
  it('names the slot that runs, not one a recent look skips', () => {
    const setting = { ...LOOK_AROUND_DEFAULTS, every: 'every-2h' as const }
    const state = {
      ...EMPTY_BOT_LOOK,
      armedAt: new Date(2026, 10, 1).getTime(),
      runs: [{ sessionId: 's1', startedAt: at(9, 30), endedAt: at(9, 34) }]
    }
    expect(lookAroundDueAt(setting, state, at(10))).toBeNull()
    expect(lookAroundNextAt(setting, state, at(9, 40))).toBe(at(12))
  })
})

describe('Look around hours in the owner’s zone', () => {
  const armedAt = Date.UTC(2026, 10, 1)
  const state = { ...EMPTY_BOT_LOOK, armedAt }
  const shanghai = {
    ...LOOK_AROUND_DEFAULTS,
    weekdaysOnly: false,
    timeZone: 'Asia/Shanghai'
  }

  it('reads a preset’s hours on the setting’s clock, not the host’s', () => {
    // 8 AM in Shanghai is 00:00 UTC, whatever zone this host is in.
    expect(lookAroundNextAt(shanghai, state, Date.UTC(2026, 11, 2, 0, 30))).toBe(
      Date.UTC(2026, 11, 2, 4, 0)
    )
  })

  it('steps a custom window by its interval and stops at its end', () => {
    const setting = {
      ...shanghai,
      custom: { on: true, intervalMinutes: 90, from: '09:00', to: '18:00' }
    }
    // 10:00 Shanghai: the next look is 10:30, then 12:00 ...
    expect(lookAroundNextAt(setting, state, Date.UTC(2026, 11, 2, 2, 0))).toBe(
      Date.UTC(2026, 11, 2, 2, 30)
    )
    // ... and after the 18:00 look, 09:00 the next morning.
    expect(lookAroundNextAt(setting, state, Date.UTC(2026, 11, 2, 10, 0))).toBe(
      Date.UTC(2026, 11, 3, 1, 0)
    )
  })

  it('skips the weekend of a weekdays-only custom window', () => {
    const setting = {
      ...shanghai,
      weekdaysOnly: true,
      custom: { on: true, intervalMinutes: 60, from: '09:00', to: '17:00' }
    }
    // Friday 2026-12-04 17:30 Shanghai -> Monday 09:00.
    expect(lookAroundNextAt(setting, state, Date.UTC(2026, 11, 4, 9, 30))).toBe(
      Date.UTC(2026, 11, 7, 1, 0)
    )
  })

  it('counts a slot from before the zone’s midnight as an earlier day', () => {
    const setting = {
      ...shanghai,
      custom: { on: true, intervalMinutes: 60, from: '09:00', to: '18:00' }
    }
    // 01:30 Shanghai on Dec 2; the 18:00 look of Dec 1 is not owed any more.
    expect(lookAroundDueAt(setting, state, Date.UTC(2026, 11, 1, 17, 30))).toBeNull()
    // 09:05 the same morning: the 09:00 look is.
    expect(lookAroundDueAt(setting, state, Date.UTC(2026, 11, 2, 1, 5))).toBe(
      Date.UTC(2026, 11, 2, 1, 0)
    )
  })

  it('runs each slot once across a spring-forward day', () => {
    const setting = {
      ...LOOK_AROUND_DEFAULTS,
      weekdaysOnly: false,
      timeZone: 'America/New_York',
      custom: { on: true, intervalMinutes: 60, from: '01:00', to: '04:00' }
    }
    const state = { ...EMPTY_BOT_LOOK, armedAt: Date.UTC(2026, 0, 1) }
    // 2026-03-08: 02:00 does not exist and runs at 03:00 EDT, with the 03:00 slot.
    const first = lookAroundNextAt(setting, state, Date.UTC(2026, 2, 8, 5, 0))
    expect(first).toBe(Date.UTC(2026, 2, 8, 6, 0))
    const second = lookAroundNextAt(setting, state, first ?? 0)
    expect(second).toBe(Date.UTC(2026, 2, 8, 7, 0))
    expect(lookAroundNextAt(setting, state, second ?? 0)).toBe(Date.UTC(2026, 2, 8, 8, 0))
  })

  it('looks at every slot of a 30-minute interval, not hourly', () => {
    const setting = {
      ...shanghai,
      custom: { on: true, intervalMinutes: 30, from: '09:00', to: '12:00' }
    }
    // Each look starts a few seconds after its slot, as the host's tick does.
    const nine = Date.UTC(2026, 11, 2, 1, 0)
    const runs = [{ sessionId: 's1', startedAt: nine + 5_000, endedAt: nine + 60_000 }]
    expect(lookAroundDueAt(setting, { ...state, runs }, nine + 30 * 60_000 + 10_000)).toBe(
      nine + 30 * 60_000
    )
    expect(lookAroundNextAt(setting, { ...state, runs }, nine + 90_000)).toBe(nine + 30 * 60_000)
  })

  it('waits a day for the first look of a one-look-a-day window', () => {
    const setting = {
      ...shanghai,
      custom: { on: true, intervalMinutes: 60, from: '09:00', to: '09:30' }
    }
    const armed = { ...state, armedAt: Date.UTC(2026, 11, 2, 0, 0) }
    // Armed at 08:00 Shanghai Dec 2: the 09:00 slot is within a day, so the first look is Dec 3.
    expect(lookAroundNextAt(setting, armed, Date.UTC(2026, 11, 2, 0, 30))).toBe(
      Date.UTC(2026, 11, 3, 1, 0)
    )
  })
})
