import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOOK_AROUND_DEFAULTS, type BotLookAround } from '../../shared/bots/bot-look-around'
import { beginRun, EMPTY_BOT_LOOK, endRun, type BotLookState } from './bot-look-around-state'
import {
  lookAroundDueAt,
  lookAroundNeverStarts,
  lookAroundNextAt,
  lookAroundSpreadMs
} from './bot-look-around-schedule'

/** Starts 13 minutes after each slot, fixed by its id. */
const BOT = { id: 'bot-4' }
const MINUTE = 60_000
const at = (hour: number, minute = 0, day = 2): number =>
  new Date(2026, 11, day, hour, minute).getTime()
const armed: BotLookState = { ...EMPTY_BOT_LOOK, armedAt: new Date(2026, 1, 1).getTime() }

const looked = (state: BotLookState, startedAt: number): BotLookState =>
  endRun(beginRun(state, `look-${startedAt}`, startedAt), `look-${startedAt}`, startedAt + 30_000)

/** Ticks once a minute as the host does, awake from `from` to `to`; each due look runs and succeeds. */
function ticks(
  state: BotLookState,
  from: number,
  to: number,
  lookAround: BotLookAround = LOOK_AROUND_DEFAULTS,
  bot = BOT
): { state: BotLookState; starts: number[] } {
  const starts: number[] = []
  let current = state
  for (let now = from; now <= to; now += MINUTE) {
    if (lookAroundDueAt({ ...bot, lookAround }, current, now) !== null) {
      starts.push(now)
      current = looked(current, now)
    }
  }
  return { state: current, starts }
}

const botStartingAfter = (minutes: number): { id: string } => {
  let index = 0
  while (lookAroundSpreadMs(`bot-${index}`) !== minutes * MINUTE) {
    index += 1
  }
  return { id: `bot-${index}` }
}

const window = (intervalMinutes: number, from: string, to: string): BotLookAround => ({
  ...LOOK_AROUND_DEFAULTS,
  weekdaysOnly: false,
  custom: { on: true, intervalMinutes, from, to }
})

afterEach(() => vi.unstubAllEnvs())

describe('a bot’s spread', () => {
  it('is whole minutes under 20, fixed by the id and even across ids', () => {
    expect(lookAroundSpreadMs(BOT.id)).toBe(13 * MINUTE)
    const perMinute = Array.from({ length: 20 }, () => 0)
    for (let index = 0; index < 20_000; index += 1) {
      perMinute[lookAroundSpreadMs(`id-${index}`) / MINUTE]! += 1
    }
    expect(perMinute).toHaveLength(20)
    expect(Math.min(...perMinute)).toBeGreaterThan(850)
    expect(Math.max(...perMinute)).toBeLessThan(1150)
  })
})

describe('scheduled looks', () => {
  it('start once per slot at the time named as next', () => {
    const { starts } = ticks(armed, at(0), at(23))
    expect(starts).toEqual([at(8, 13), at(12, 13), at(16, 13), at(20, 13)])
    expect(lookAroundNextAt(BOT, armed, at(8, 12))).toBe(at(8, 13))
    expect(lookAroundNextAt(BOT, armed, at(8, 13))).toBe(at(12, 13))
  })

  it('names the slot that runs, not one a recent look skips', () => {
    const bot = { ...BOT, lookAround: { ...LOOK_AROUND_DEFAULTS, every: 'every-2h' as const } }
    const state = looked(armed, at(9, 30))
    expect(lookAroundDueAt(bot, state, at(10, 13))).toBeNull()
    expect(lookAroundNextAt(bot, state, at(9, 40))).toBe(at(12, 13))
  })

  it('on the day of the update, neither repeat the look already made on the hour nor drop one', () => {
    expect(ticks(looked(armed, at(8)), at(8, 5), at(11, 59)).starts).toEqual([])
    expect(ticks(armed, at(8, 5), at(11, 59)).starts).toEqual([at(8, 13)])
  })

  it('catch up a slot slept through once, without a second look at the next start', () => {
    expect(ticks(armed, at(8, 5), at(11)).starts).toEqual([at(8, 13)])
    expect(ticks(armed, at(9), at(13)).starts).toEqual([at(9), at(12, 13)])
    expect(ticks(armed, at(12, 5), at(16)).starts).toEqual([at(12, 5)])
  })

  it('count a look started by hand as they did on the hour', () => {
    for (const byHand of [at(11, 5), at(12, 5)]) {
      const state = looked(armed, byHand)
      expect(ticks(state, byHand + MINUTE, at(16)).starts).toEqual([])
      expect(lookAroundNextAt(BOT, state, at(12, 6))).toBe(at(16, 13))
    }
    expect(ticks(looked(armed, at(10, 55)), at(11), at(16)).starts).toEqual([at(12, 13)])
  })

  it('survive the setting going off and on before the start, and wait when it comes on after', () => {
    const since = (time: number) => ({ ...LOOK_AROUND_DEFAULTS, since: time })
    expect(ticks(armed, at(12, 5), at(16), since(at(12, 5))).starts).toEqual([at(12, 13)])
    expect(ticks(armed, at(12, 14), at(16, 13), since(at(12, 14))).starts).toEqual([at(16, 13)])
  })

  it('name the first start after a usage limit resets inside the 20 minutes', () => {
    const run = beginRun(armed, 'limited', at(8, 13))
    const state = endRun(run, 'limited', at(8, 14), 'limit', false, false, {
      resetsAt: at(8, 5, 3)
    })
    expect(lookAroundNextAt(BOT, state, at(9))).toBe(at(8, 13, 3))
    expect(ticks(state, at(9), at(8, 13, 3)).starts).toEqual([at(8, 13, 3)])
  })

  it.each([
    ['spring', 2, 8],
    ['fall', 10, 1]
  ])('keep their wall-clock time over the %s clock change', (_season, month, day) => {
    vi.stubEnv('TZ', 'America/New_York')
    const local = (offset: number, hour: number, minute = 0) =>
      new Date(2026, month, day + offset, hour, minute).getTime()
    expect(local(1, 0) - local(0, 0)).not.toBe(24 * 60 * MINUTE)
    const setting = { ...LOOK_AROUND_DEFAULTS, every: 'mornings' as const, weekdaysOnly: false }
    const { starts } = ticks(armed, local(-1, 0), local(1, 23), setting)
    expect(starts).toEqual([local(-1, 8, 13), local(0, 8, 13), local(1, 8, 13)])
  })

  it('do not repeat when the computer moves an hour west after its look', () => {
    vi.stubEnv('TZ', 'Europe/Berlin')
    const morning = ticks(armed, at(8), at(8, 30))
    const movedAt = at(8, 31)
    expect(morning.starts).toEqual([at(8, 13)])
    vi.stubEnv('TZ', 'Europe/London')
    expect(new Date(movedAt).getHours()).toBe(7)
    expect(ticks(morning.state, movedAt, at(16)).starts).toEqual([at(12, 13)])
  })
})

describe('custom hours with a bot’s spread', () => {
  it.each([
    [30, '11:00', [0, 30, 60, 90, 120]],
    [60, '12:00', [0, 60, 120, 180]],
    [120, '15:00', [0, 120, 240, 360]]
  ])('look at every slot %i minutes apart, whatever the spread', (interval, to, slots) => {
    const setting = window(interval, '09:00', to)
    // The host's tick lands some seconds into the minute.
    const lag = 40_000
    for (let spread = 0; spread < 20; spread += 1) {
      const bot = { ...botStartingAfter(spread), lookAround: setting }
      const named = slots.map((slot) => at(9, slot + spread))
      const { starts } = ticks(armed, at(8, 55) + lag, at(16) + lag, setting, bot)
      expect(starts).toEqual(named.map((start) => start + lag))
      for (const [index, start] of starts.slice(0, -1).entries()) {
        const state = looked(armed, start)
        expect(lookAroundNextAt(bot, state, start + MINUTE)).toBe(named[index + 1])
      }
    }
  })

  it('measure a look by hand to the start, and give it a slot it falls just inside', () => {
    const setting = window(30, '09:00', '18:00')
    const bot = { ...botStartingAfter(19), lookAround: setting }
    // 29 minutes before the 12:19 start, so that look still runs.
    const before = looked(armed, at(11, 50))
    expect(ticks(before, at(11, 51), at(12, 19), setting, bot).starts).toEqual([at(12, 19)])
    // Between the 12:00 slot and its start: it is that slot's look.
    const byHand = looked(armed, at(12, 1))
    expect(lookAroundDueAt(bot, byHand, at(12, 19))).toBeNull()
    expect(lookAroundNextAt(bot, byHand, at(12, 2))).toBe(at(12, 49))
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
  const on = (lookAround: BotLookAround) => ({ ...BOT, lookAround })

  it('reads a preset’s hours on the setting’s clock, not the host’s', () => {
    // 8 AM in Shanghai is 00:00 UTC, whatever zone this host is in.
    expect(lookAroundNextAt(on(shanghai), state, Date.UTC(2026, 11, 2, 0, 30))).toBe(
      Date.UTC(2026, 11, 2, 4, 13)
    )
  })

  it('steps a custom window by its interval and stops at its end', () => {
    const bot = on({
      ...shanghai,
      custom: { on: true, intervalMinutes: 90, from: '09:00', to: '18:00' }
    })
    // 10:00 Shanghai: the next look is the 10:30 slot's, then 12:00 ...
    expect(lookAroundNextAt(bot, state, Date.UTC(2026, 11, 2, 2, 0))).toBe(
      Date.UTC(2026, 11, 2, 2, 43)
    )
    // ... and after the 18:00 look, 09:00 the next morning.
    expect(lookAroundNextAt(bot, state, Date.UTC(2026, 11, 2, 10, 13))).toBe(
      Date.UTC(2026, 11, 3, 1, 13)
    )
  })

  it('skips the weekend of a weekdays-only custom window', () => {
    const bot = on({
      ...shanghai,
      weekdaysOnly: true,
      custom: { on: true, intervalMinutes: 60, from: '09:00', to: '17:00' }
    })
    // Friday 2026-12-04 17:30 Shanghai -> Monday 09:00.
    expect(lookAroundNextAt(bot, state, Date.UTC(2026, 11, 4, 9, 30))).toBe(
      Date.UTC(2026, 11, 7, 1, 13)
    )
  })

  it('takes the weekday of the owner’s zone, not the host’s, for a spread start', () => {
    vi.stubEnv('TZ', 'America/New_York')
    const setting = { ...shanghai, weekdaysOnly: true }
    // Friday 19:00 to Monday 09:00 in Shanghai; Monday 08:13 there is still Sunday on the host.
    const from = Date.UTC(2026, 11, 4, 11, 0)
    const friday = looked(state, Date.UTC(2026, 11, 4, 8, 13))
    const { starts } = ticks(friday, from, Date.UTC(2026, 11, 7, 1, 0), setting)
    expect(starts).toEqual([Date.UTC(2026, 11, 4, 12, 13), Date.UTC(2026, 11, 7, 0, 13)])
  })

  it('never starts a slot the spread carries past the zone’s midnight', () => {
    vi.stubEnv('TZ', 'America/New_York')
    // Slots 23:00 and 23:50 in Shanghai, 10:00 and 10:50 on the host.
    const setting = { ...window(50, '23:00', '23:50'), timeZone: 'Asia/Shanghai' }
    const from = Date.UTC(2026, 11, 2, 14, 0)
    const { state: after, starts } = ticks(state, from, Date.UTC(2026, 11, 2, 17, 0), setting)
    expect(starts).toEqual([Date.UTC(2026, 11, 2, 15, 13)])
    expect(lookAroundNextAt(on(setting), after, Date.UTC(2026, 11, 2, 15, 14))).toBe(
      Date.UTC(2026, 11, 3, 15, 13)
    )
    // A smaller spread keeps the 23:50 slot inside its day.
    const early = botStartingAfter(9)
    expect(ticks(state, from, Date.UTC(2026, 11, 2, 17, 0), setting, early).starts).toEqual([
      Date.UTC(2026, 11, 2, 15, 9),
      Date.UTC(2026, 11, 2, 15, 59)
    ])
    // Hours holding no start that stays in its day name none.
    const never = { ...window(60, '23:50', '23:59'), timeZone: 'Asia/Shanghai' }
    expect(lookAroundNextAt(on(never), state, from)).toBeUndefined()
  })

  it('names the chosen times a bot’s spread carries past midnight', () => {
    const lastAt2350 = window(50, '23:00', '23:50')
    expect(lookAroundNeverStarts(lastAt2350, botStartingAfter(9).id)).toEqual([])
    expect(lookAroundNeverStarts(lastAt2350, botStartingAfter(10).id)).toEqual(['23:50'])
    expect(lookAroundNeverStarts(LOOK_AROUND_DEFAULTS, botStartingAfter(19).id)).toEqual([])
  })

  it('counts a slot from before the zone’s midnight as an earlier day', () => {
    const bot = on({
      ...shanghai,
      custom: { on: true, intervalMinutes: 60, from: '09:00', to: '18:00' }
    })
    // 01:30 Shanghai on Dec 2; the 18:00 look of Dec 1 is not owed any more.
    expect(lookAroundDueAt(bot, state, Date.UTC(2026, 11, 1, 17, 30))).toBeNull()
    // 09:15 the same morning: the 09:00 look is.
    expect(lookAroundDueAt(bot, state, Date.UTC(2026, 11, 2, 1, 15))).toBe(
      Date.UTC(2026, 11, 2, 1, 0)
    )
  })

  it('runs each slot once across a spring-forward day', () => {
    const bot = on({
      ...window(60, '01:00', '04:00'),
      timeZone: 'America/New_York'
    })
    const state = { ...EMPTY_BOT_LOOK, armedAt: Date.UTC(2026, 0, 1) }
    // 2026-03-08: 02:00 does not exist and runs at 03:00 EDT, with the 03:00 slot.
    const first = lookAroundNextAt(bot, state, Date.UTC(2026, 2, 8, 5, 0))
    expect(first).toBe(Date.UTC(2026, 2, 8, 6, 13))
    const second = lookAroundNextAt(bot, state, first ?? 0)
    expect(second).toBe(Date.UTC(2026, 2, 8, 7, 13))
    expect(lookAroundNextAt(bot, state, second ?? 0)).toBe(Date.UTC(2026, 2, 8, 8, 13))
  })

  it('waits a day for the first look of a one-look-a-day window', () => {
    const bot = on({
      ...shanghai,
      custom: { on: true, intervalMinutes: 60, from: '09:00', to: '09:30' }
    })
    const armed = { ...state, armedAt: Date.UTC(2026, 11, 2, 0, 0) }
    // Armed at 08:00 Shanghai Dec 2: the 09:00 slot is within a day, so the first look is Dec 3.
    expect(lookAroundNextAt(bot, armed, Date.UTC(2026, 11, 2, 0, 30))).toBe(
      Date.UTC(2026, 11, 3, 1, 13)
    )
  })
})
