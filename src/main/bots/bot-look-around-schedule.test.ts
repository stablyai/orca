import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  botLookAround,
  LOOK_AROUND_DEFAULTS,
  type LookAroundSetting
} from '../../shared/bots/bot-look-around'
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

describe('looks in the bot’s time zone', () => {
  const armed = { ...EMPTY_BOT_LOOK, armedAt: Date.parse('2026-11-01T00:00:00Z') }

  function nextLooks(setting: LookAroundSetting, from: string, count: number): string[] {
    const looks: string[] = []
    let after = Date.parse(from)
    while (looks.length < count) {
      after = lookAroundNextAt(setting, armed, after) ?? Number.NaN
      looks.push(new Date(after).toISOString())
    }
    return looks
  }

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('keeps that zone’s 8 AM to 8 PM and its weekdays, whatever day it is in UTC', () => {
    // Friday's last two looks in Los Angeles (UTC-8) fall on Saturday in UTC.
    expect(
      nextLooks(botLookAround({ timezone: 'America/Los_Angeles' }), '2026-12-04T15:00:00Z', 5)
    ).toEqual([
      '2026-12-04T16:00:00.000Z',
      '2026-12-04T20:00:00.000Z',
      '2026-12-05T00:00:00.000Z',
      '2026-12-05T04:00:00.000Z',
      '2026-12-07T16:00:00.000Z'
    ])
    // Monday's first look in Auckland (UTC+13) falls on Sunday in UTC.
    expect(
      nextLooks(botLookAround({ timezone: 'Pacific/Auckland' }), '2026-12-04T08:00:00Z', 1)
    ).toEqual(['2026-12-06T19:00:00.000Z'])
  })

  it('stays at 8 AM across that zone’s daylight saving change', () => {
    const mornings = botLookAround({
      lookAround: { ...LOOK_AROUND_DEFAULTS, every: 'mornings', weekdaysOnly: false },
      timezone: 'America/New_York'
    })
    expect(nextLooks(mornings, '2027-03-12T20:00:00Z', 3)).toEqual([
      '2027-03-13T13:00:00.000Z',
      '2027-03-14T12:00:00.000Z',
      '2027-03-15T12:00:00.000Z'
    ])
  })

  it('catches up a missed look until midnight there', () => {
    const setting = botLookAround({ timezone: 'Asia/Hong_Kong' })
    const eightPm = Date.parse('2026-12-02T12:00:00Z')
    expect(lookAroundDueAt(setting, armed, Date.parse('2026-12-02T15:59:00Z'))).toBe(eightPm)
    expect(lookAroundDueAt(setting, armed, Date.parse('2026-12-02T16:00:00Z'))).toBeNull()
  })

  // Windows Node uses the OS time zone and ignores runtime TZ changes.
  it.skipIf(process.platform === 'win32')('follows the host’s clock with no zone', () => {
    vi.stubEnv('TZ', 'Asia/Tokyo')
    expect(nextLooks(botLookAround({}), '2026-12-01T12:00:00Z', 2)).toEqual([
      '2026-12-01T23:00:00.000Z',
      '2026-12-02T03:00:00.000Z'
    ])
  })
})
