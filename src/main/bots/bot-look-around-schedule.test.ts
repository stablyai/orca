import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOOK_AROUND_DEFAULTS, type BotLookAround } from '../../shared/bots/bot-look-around'
import { beginRun, EMPTY_BOT_LOOK, endRun, type BotLookState } from './bot-look-around-state'
import { lookAroundDueAt, lookAroundNextAt, lookAroundSpreadMs } from './bot-look-around-schedule'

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
  lookAround: BotLookAround = LOOK_AROUND_DEFAULTS
): { state: BotLookState; starts: number[] } {
  const starts: number[] = []
  let current = state
  for (let now = from; now <= to; now += MINUTE) {
    if (lookAroundDueAt({ ...BOT, lookAround }, current, now) !== null) {
      starts.push(now)
      current = looked(current, now)
    }
  }
  return { state: current, starts }
}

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

describe('looks in the bot’s time zone', () => {
  function nextLooks(
    bot: { timezone?: string; lookAround?: BotLookAround },
    from: string,
    count: number
  ): string[] {
    const looks: string[] = []
    let after = Date.parse(from)
    while (looks.length < count) {
      after = lookAroundNextAt({ ...BOT, ...bot }, armed, after) ?? Number.NaN
      looks.push(new Date(after).toISOString())
    }
    return looks
  }

  it('keeps that zone’s 8 AM to 8 PM and its weekdays, whatever day it is in UTC', () => {
    // Friday's last two looks in Los Angeles (UTC-8) fall on Saturday in UTC.
    expect(nextLooks({ timezone: 'America/Los_Angeles' }, '2026-12-04T15:00:00Z', 5)).toEqual([
      '2026-12-04T16:13:00.000Z',
      '2026-12-04T20:13:00.000Z',
      '2026-12-05T00:13:00.000Z',
      '2026-12-05T04:13:00.000Z',
      '2026-12-07T16:13:00.000Z'
    ])
    // Monday's first look in Auckland (UTC+13) falls on Sunday in UTC.
    expect(nextLooks({ timezone: 'Pacific/Auckland' }, '2026-12-04T08:00:00Z', 1)).toEqual([
      '2026-12-06T19:13:00.000Z'
    ])
  })

  it('stays at 8 AM across that zone’s daylight saving change', () => {
    const lookAround = { ...LOOK_AROUND_DEFAULTS, every: 'mornings' as const, weekdaysOnly: false }
    expect(
      nextLooks({ timezone: 'America/New_York', lookAround }, '2027-03-12T20:00:00Z', 3)
    ).toEqual(['2027-03-13T13:13:00.000Z', '2027-03-14T12:13:00.000Z', '2027-03-15T12:13:00.000Z'])
  })

  it('catches up a missed look until midnight there', () => {
    const bot = { ...BOT, timezone: 'Asia/Hong_Kong' }
    const eightPm = Date.parse('2026-12-02T12:00:00Z')
    expect(lookAroundDueAt(bot, armed, Date.parse('2026-12-02T15:59:00Z'))).toBe(eightPm)
    expect(lookAroundDueAt(bot, armed, Date.parse('2026-12-02T16:00:00Z'))).toBeNull()
  })

  // Windows Node uses the OS time zone and ignores runtime TZ changes.
  it.skipIf(process.platform === 'win32')('follows the host’s clock with no zone', () => {
    vi.stubEnv('TZ', 'Asia/Tokyo')
    expect(nextLooks({}, '2026-12-01T12:00:00Z', 2)).toEqual([
      '2026-12-01T23:13:00.000Z',
      '2026-12-02T03:13:00.000Z'
    ])
  })
})
