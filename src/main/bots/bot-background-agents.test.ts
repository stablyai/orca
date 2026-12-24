import { describe, expect, it, vi } from 'vitest'
import { BOT_AGENTS, BotSchema, type Bot } from '../../shared/bot-types'
import { lookAroundSupported } from '../../shared/bots/bot-look-around'
import {
  BotTidyUpSchema,
  BotTidyUpViewSchema,
  TIDY_UP_DEFAULT_AT,
  TIDY_UP_HALF_HOURS,
  botTidyUp,
  tidyUpSlot,
  tidyUpTimeChoices
} from '../../shared/bots/bot-tidy-up'
import { BotUpdate, applyBotUpdates } from '../../shared/rpc-contract/bots-params'
import { BotLookAroundStore } from './bot-look-around-store'
import {
  beginTidyUp,
  endTidyUp,
  tidyNowRefusal,
  tidyUpDue,
  tidyUpOfferedNow,
  tidyUpOwed,
  tidyUpStartOffset
} from './bot-memory-tidy-up'

const idle = { running: false, busy: false }
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).getTime()

const BASE_BOT: Bot = {
  id: 'bot-1',
  name: 'Docs helper',
  hostId: 'local',
  folder: 'docs-helper',
  folderWorkspaceId: 'fw-1',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: at(1, 9),
  updatedAt: at(1, 9)
}

describe('background runs by agent', () => {
  it.each(BOT_AGENTS)(
    '%s runs memory upkeep; Look around only on Claude Code and Codex',
    (agent) => {
      expect(tidyNowRefusal({ agent, paused: false }, idle)).toBeNull()
      expect(lookAroundSupported(agent)).toBe(agent === 'claude' || agent === 'codex')
    }
  )

  it('first runs an existing bot on a newly supported agent at the next night, not at once', () => {
    const bot = { id: 'bot-1', agent: 'opencode' as const, createdAt: at(1, 9) }
    const noon = at(20, 12)
    const offered = tidyUpOfferedNow(bot, { runs: [] }, noon)
    expect(offered).toEqual({ runs: [], offeredAt: noon })
    expect(tidyUpOwed(bot, offered!, noon + 60_000)).toBe(false)
    expect(tidyUpOwed(bot, offered!, at(21, 4) + 60_000)).toBe(true)
    // Never stamped again, and never for agents that tidied before or a bot that set it.
    expect(tidyUpOfferedNow(bot, offered!, at(21, 4))).toBeNull()
    expect(tidyUpOfferedNow({ agent: 'claude' }, { runs: [] }, noon)).toBeNull()
    // Offered inside a night's window, it waits for the next night's.
    const night = tidyUpOfferedNow(bot, { runs: [] }, at(20, 4))!
    expect(tidyUpOwed(bot, night, at(20, 4) + 60_000)).toBe(false)
    expect(tidyUpOwed(bot, night, at(20, 7))).toBe(false)
    expect(tidyUpOwed(bot, night, at(21, 4) + 60_000)).toBe(true)
    expect(tidyUpOfferedNow({ agent: 'grok', tidyUp: { on: true } }, { runs: [] }, noon)).toBeNull()
  })

  it('starts each bot at its own fixed point in the night, before which it is not due', () => {
    const bot = { id: 'bot-1', createdAt: at(1, 9) }
    const start = at(21, 3) + tidyUpStartOffset(bot.id)
    expect(tidyUpStartOffset(bot.id)).toBe(tidyUpStartOffset('bot-1'))
    expect(tidyUpOwed(bot, { runs: [] }, start - 1)).toBe(false)
    expect(tidyUpOwed(bot, { runs: [] }, start)).toBe(true)
    // A host asleep through the night's hours catches up on waking, whatever the offset.
    expect(tidyUpOwed(bot, { runs: [] }, at(21, 9))).toBe(true)
  })
})

describe('custom memory upkeep schedule time', () => {
  it('defaults old saved settings without a time field to 3:00 AM and salvages malformed values', () => {
    expect(botTidyUp({}).at).toBe(TIDY_UP_DEFAULT_AT)
    expect(botTidyUp({ tidyUp: { on: true } }).at).toBe(TIDY_UP_DEFAULT_AT)
    expect(botTidyUp({ tidyUp: { on: true, every: 'week' } }).at).toBe(TIDY_UP_DEFAULT_AT)
    expect(BotTidyUpSchema.parse({ on: true, every: 'week' }).at).toBeUndefined()
    expect(BotTidyUpSchema.parse({ on: true, at: '99:99' }).at).toBe(TIDY_UP_DEFAULT_AT)

    const oldBot = { id: 'bot-legacy', createdAt: at(1, 9), tidyUp: { on: true } }
    const start = at(21, 3) + tidyUpStartOffset(oldBot.id)
    expect(tidyUpOwed(oldBot, { runs: [], checkedAt: at(20, 4) }, start - 1)).toBe(false)
    expect(tidyUpOwed(oldBot, { runs: [], checkedAt: at(20, 4) }, start)).toBe(true)
  })

  it('respects a custom afternoon time with its per-bot spread and catch-up after sleep', () => {
    const bot = {
      id: 'bot-afternoon',
      createdAt: at(1, 9),
      tidyUp: { on: true, every: 'night' as const, at: '14:30' }
    }
    const offset = tidyUpStartOffset(bot.id)
    const ranYesterday = { runs: [], checkedAt: at(20, 15, 30) }
    // Not due at the old 3 AM slot or right before 2:30 PM + offset.
    expect(tidyUpOwed(bot, ranYesterday, at(21, 4))).toBe(false)
    expect(tidyUpOwed(bot, ranYesterday, at(21, 14, 30) + offset - 1)).toBe(false)
    // Due at 2:30 PM + offset.
    expect(tidyUpOwed(bot, ranYesterday, at(21, 14, 30) + offset)).toBe(true)
    // Past the 5-hour window (after 7:30 PM), catches up regardless of offset.
    expect(
      tidyUpDue(ranYesterday, at(21, 20, 0), 'night', at(1, 9), 59 * 60_000, { at: '14:30' })
    ).toBe(true)
  })

  it('handles late-evening times wrapping past midnight without losing spread or catch-up', () => {
    expect(tidyUpSlot(at(22, 0, 15), { at: '23:30' })).toBe(at(21, 23, 30))
    expect(tidyUpSlot(at(21, 23, 45), { at: '23:30' })).toBe(at(21, 23, 30))
    expect(tidyUpSlot(at(21, 23, 29), { at: '23:30' })).toBe(at(20, 23, 30))

    const ranPrev = { runs: [], checkedAt: at(21, 0, 30) }
    const offset45m = 45 * 60_000
    // 23:30 + 45m = 00:15 next day: spread still enforced past midnight inside the 5h window.
    expect(tidyUpDue(ranPrev, at(22, 0, 14), 'night', at(1, 9), offset45m, { at: '23:30' })).toBe(
      false
    )
    expect(tidyUpDue(ranPrev, at(22, 0, 15), 'night', at(1, 9), offset45m, { at: '23:30' })).toBe(
      true
    )
    // Past 23:30 + 5h (= 04:30), catches up on wake.
    expect(tidyUpDue(ranPrev, at(22, 5, 0), 'night', at(1, 9), offset45m, { at: '23:30' })).toBe(
      true
    )
    // Enabled after 23:30 does not catch up past 04:30 for that already-started cycle.
    expect(tidyUpDue({ runs: [] }, at(22, 5, 0), 'night', at(22, 0, 10), 0, { at: '23:30' })).toBe(
      false
    )
  })

  it.each([
    { every: 'night' as const, time: '14:30', runDay: 10, nextDay: 11, hour: 14, minute: 30 },
    { every: 'week' as const, time: '14:30', runDay: 10, nextDay: 17, hour: 14, minute: 30 },
    { every: 'week' as const, time: '23:30', runDay: 10, nextDay: 17, hour: 23, minute: 30 }
  ])(
    'combines $every with custom time $time across cycles',
    ({ every, time, runDay, nextDay, hour, minute }) => {
      const bot = {
        id: `bot-${every}-${time}`,
        createdAt: at(1, 9),
        tidyUp: { on: true, every, at: time }
      }
      const offset = tidyUpStartOffset(bot.id)
      const ranAt = at(runDay, hour, minute) + offset
      const afterRun = {
        runs: [{ sessionId: 's1', startedAt: ranAt, endedAt: ranAt + 30_000 }],
        through: ranAt
      }
      // Not due again before the next scheduled cycle.
      for (let day = runDay + 1; day < nextDay; day++) {
        expect(tidyUpOwed(bot, afterRun, at(day, hour, minute) + offset + 60_000)).toBe(false)
      }
      const nextStart = at(nextDay, hour, minute) + offset
      expect(tidyUpOwed(bot, afterRun, nextStart - 1)).toBe(false)
      expect(tidyUpOwed(bot, afterRun, nextStart)).toBe(true)
    }
  )

  it('keeps the scheduled day of a run across restarts and moves to a later time', async () => {
    const startedAt = at(20, 3, 15)
    const moved = {
      id: 'bot-0',
      createdAt: at(1, 9),
      tidyUp: { on: true, at: '22:00', atSince: at(20, 10) }
    }
    const scheduled = at(20, 22) + tidyUpStartOffset(moved.id)
    let saved = ''
    const store = () =>
      new BotLookAroundStore(
        {
          read: () => saved,
          write: async (text) => {
            saved = text
          }
        },
        () => {}
      )
    const before = store()
    for (const [id, time, outcome] of [
      ['today', '03:00', { through: startedAt }],
      ['catch-up', '23:30', { through: startedAt }],
      ['failed', '03:00', { error: 'could not start', alerted: false }]
    ] as const) {
      const run = beginTidyUp({ runs: [] }, 's', startedAt, { tidyUp: { on: true, at: time } })
      const tidyUp = endTidyUp(run, 's', startedAt + 30_000, outcome)
      before.update(id, (state) => ({ state: { ...state, tidyUp }, result: null }))
    }
    await before.flushed()
    const after = store()
    const today = after.get('today').tidyUp!
    const catchUp = after.get('catch-up').tidyUp!
    expect(tidyUpOwed(moved, today, scheduled)).toBe(false)
    expect(tidyUpOwed(moved, today, at(21, 23))).toBe(true)
    expect(tidyUpOwed(moved, catchUp, scheduled)).toBe(true)
    expect(tidyUpOwed(moved, after.get('failed').tidyUp!, scheduled)).toBe(true)
  })

  it('does not trigger an extra run when changing the time mid-day after today already tidied', () => {
    vi.useFakeTimers()
    try {
      const ranAt = at(20, 3, 15)
      const afterMorningRun = {
        runs: [{ sessionId: 's-morning', startedAt: ranAt, endedAt: ranAt + 30_000 }],
        through: ranAt
      }
      // At 2:00 PM on day 20, user changes default 3:00 AM to 1:00 PM.
      vi.setSystemTime(at(20, 14, 0))
      const movedEarlier = applyBotUpdates(BASE_BOT, { tidyUp: { at: '13:00' } })
      const offset = tidyUpStartOffset(movedEarlier.id)
      // Must not run a second time at 2:01 PM or later that day (even past the 5h window).
      expect(tidyUpOwed(movedEarlier, afterMorningRun, at(20, 14, 1))).toBe(false)
      expect(tidyUpOwed(movedEarlier, afterMorningRun, at(20, 19, 0))).toBe(false)
      expect(tidyUpOwed(movedEarlier, afterMorningRun, at(21, 13, 0) + offset - 1)).toBe(false)
      // Runs at the next day's window after 1:00 PM.
      expect(tidyUpOwed(movedEarlier, afterMorningRun, at(21, 13, 0) + offset)).toBe(true)

      // Picking the exact current minute (2:00 PM at 2:00 PM) also waits for tomorrow's window.
      const pickedNow = applyBotUpdates(BASE_BOT, { tidyUp: { at: '14:00' } })
      expect(tidyUpOwed(pickedNow, afterMorningRun, at(20, 14, 0) + offset)).toBe(false)
      expect(tidyUpOwed(pickedNow, afterMorningRun, at(21, 14, 0) + offset)).toBe(true)

      // Every 7 days keeps the 6-day guard after a time change too.
      const weeklyBot = applyBotUpdates(BASE_BOT, { tidyUp: { every: 'week' } })
      const weeklyMoved = applyBotUpdates(weeklyBot, { tidyUp: { at: '13:00' } })
      expect(tidyUpOwed(weeklyMoved, afterMorningRun, at(20, 14, 1))).toBe(false)
      expect(tidyUpOwed(weeklyMoved, afterMorningRun, at(21, 13, 0) + offset)).toBe(false)
      expect(tidyUpOwed(weeklyMoved, afterMorningRun, at(25, 13, 0) + offset)).toBe(false)
      expect(tidyUpOwed(weeklyMoved, afterMorningRun, at(26, 13, 0) + offset)).toBe(true)

      // No run today: set 9:30 PM (last ran yesterday), at 8:00 PM move to 6:00 PM -> owed now.
      vi.setSystemTime(at(19, 12, 0))
      const eveningBot = applyBotUpdates(BASE_BOT, { tidyUp: { at: '21:30' } })
      const ranYesterday = at(19, 21, 45)
      const afterYesterdayRun = {
        runs: [
          { sessionId: 's-yesterday', startedAt: ranYesterday, endedAt: ranYesterday + 30_000 }
        ],
        through: ranYesterday
      }
      vi.setSystemTime(at(20, 20, 0))
      const movedToSixPm = applyBotUpdates(eveningBot, { tidyUp: { at: '18:00' } })
      expect(tidyUpOwed(movedToSixPm, afterYesterdayRun, at(20, 20, 1))).toBe(true)
      expect(tidyUpOwed(movedToSixPm, { runs: [] }, at(20, 20, 1))).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('merges frequency, time, and toggle updates independently without resetting the other', () => {
    const withTime = applyBotUpdates(BASE_BOT, { tidyUp: { at: '21:30' } })
    expect(withTime.tidyUp).toMatchObject({ on: true, every: 'night', at: '21:30' })
    const firstAtSince = withTime.tidyUp?.atSince
    expect(firstAtSince).toBeTypeOf('number')

    const withWeek = applyBotUpdates(withTime, { tidyUp: { every: 'week' } })
    expect(withWeek.tidyUp).toEqual({
      on: true,
      every: 'week',
      at: '21:30',
      atSince: firstAtSince
    })

    const withNewTime = applyBotUpdates(withWeek, { tidyUp: { at: '06:30' } })
    expect(withNewTime.tidyUp).toMatchObject({ on: true, every: 'week', at: '06:30' })

    const off = applyBotUpdates(withNewTime, { tidyUp: { on: false } })
    const backOn = applyBotUpdates(off, { tidyUp: { on: true } })
    expect(backOn.tidyUp?.every).toBe('week')
    expect(backOn.tidyUp?.at).toBe('06:30')
    expect(backOn.tidyUp?.since).toBeTypeOf('number')

    // RPC input rejects invalid times and accepts valid HH:MM.
    expect(
      BotUpdate.safeParse({ botId: 'bot-1', updates: { tidyUp: { at: '14:30' } } }).success
    ).toBe(true)
    expect(
      BotUpdate.safeParse({ botId: 'bot-1', updates: { tidyUp: { at: '25:00' } } }).success
    ).toBe(false)
    expect(
      BotUpdate.safeParse({ botId: 'bot-1', updates: { tidyUp: { at: '3:00' } } }).success
    ).toBe(false)

    // View schema reads both new hosts (with `at`) and older hosts (without `at`).
    const baseView = { last: null, running: false, turnedOff: null, error: null }
    expect(
      BotTidyUpViewSchema.parse({ ...baseView, setting: { on: true, every: 'night', at: '18:30' } })
        .setting.at
    ).toBe('18:30')
    expect(
      BotTidyUpViewSchema.parse({ ...baseView, setting: { on: true, every: 'week' } }).setting.at
    ).toBeUndefined()

    expect(TIDY_UP_HALF_HOURS).toHaveLength(48)
    expect(tidyUpTimeChoices('03:00')).toHaveLength(48)
    expect(tidyUpTimeChoices('14:15')).toContain('14:15')
    expect(tidyUpTimeChoices('14:15')).toHaveLength(49)
  })
})

describe('memory upkeep in the bot’s time zone', () => {
  const offset = tidyUpStartOffset(BASE_BOT.id)
  const utc = (time: string): number => Date.parse(`${time}Z`)

  it('starts at 3 AM and stops catching up a new bot at 8 AM on that zone’s clock', () => {
    // 3 AM to 8 AM on December 3 in Hong Kong.
    const [from, until] = [utc('2026-12-02T19:00'), utc('2026-12-03T00:00')]
    const bot = { ...BASE_BOT, timezone: 'Asia/Hong_Kong' }
    const checkedLastNight = { runs: [], checkedAt: utc('2026-12-01T20:00') }
    expect(tidyUpOwed(bot, checkedLastNight, from + offset - 1)).toBe(false)
    expect(tidyUpOwed(bot, checkedLastNight, from + offset)).toBe(true)

    const madeThatNight = { ...bot, createdAt: from + 60_000 }
    expect(tidyUpOwed(madeThatNight, { runs: [] }, until - 1)).toBe(true)
    expect(tidyUpOwed(madeThatNight, { runs: [] }, until)).toBe(false)
  })

  it('keeps one start a day across that zone’s daylight saving change', () => {
    const start = { at: '02:30', timezone: 'America/New_York' }
    const slots = ['2027-03-13T20:00', '2027-03-14T20:00', '2027-03-15T20:00'].map((now) =>
      new Date(tidyUpSlot(utc(now), start)).toISOString()
    )
    // 2:30 AM doesn't exist on March 14, so that night starts at 3:30 AM.
    expect(slots).toEqual([
      '2027-03-13T07:30:00.000Z',
      '2027-03-14T07:30:00.000Z',
      '2027-03-15T06:30:00.000Z'
    ])
  })

  it('does not run a second time that day when the zone moves its start later', () => {
    vi.useFakeTimers()
    try {
      const inUtc = { ...BASE_BOT, timezone: 'UTC' }
      const ranAt = utc('2026-12-02T03:20')
      const ran = endTidyUp(beginTidyUp({ runs: [] }, 's1', ranAt, inUtc), 's1', ranAt + 30_000, {
        through: ranAt
      })
      // It was 12:20 AM in São Paulo (UTC-3), where 3 AM of the same day is still ahead.
      vi.setSystemTime(utc('2026-12-02T04:20'))
      const moved = applyBotUpdates(inUtc, { timezone: 'America/Sao_Paulo' })
      expect(tidyUpOwed(moved, ran, utc('2026-12-02T06:00') + offset)).toBe(false)
      expect(tidyUpOwed(moved, ran, utc('2026-12-03T06:00') + offset)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('saves a known zone, refuses an unknown one, and drops it on null', () => {
    const update = (timezone: string | null) =>
      BotUpdate.safeParse({ botId: 'bot-1', updates: { timezone } })
    expect(update('Mars/Olympus').error?.issues[0]?.message).toBe(
      'Unknown time zone "Mars/Olympus"; use an IANA name like America/New_York.'
    )
    expect(update(null).success).toBe(true)

    const zoned = applyBotUpdates(BASE_BOT, { timezone: 'Asia/Hong_Kong' })
    expect(BotSchema.parse(zoned).timezone).toBe('Asia/Hong_Kong')
    expect(applyBotUpdates(zoned, { timezone: null })).not.toHaveProperty('timezone')
  })
})
