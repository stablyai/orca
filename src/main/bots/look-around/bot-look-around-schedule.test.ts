import { afterEach, expect, it, vi } from 'vitest'
import {
  LOOK_AROUND_DEFAULTS,
  type BotLookAround
} from '../../../shared/bots/look-around/bot-look-around'
import { beginRun, EMPTY_BOT_LOOK, endRun, type BotLookState } from './bot-look-around-state'
import { lookAroundDueAt, lookAroundSpreadMs } from './bot-look-around-schedule'

const MINUTE = 60_000

const looked = (state: BotLookState, startedAt: number): BotLookState =>
  endRun(beginRun(state, `look-${startedAt}`, startedAt), `look-${startedAt}`, startedAt + 30_000)

/** Ticks once a minute as the host does; each due look runs and succeeds. */
function starts(
  botId: string,
  lookAround: BotLookAround,
  state: BotLookState,
  from: number,
  to: number
): number[] {
  const started: number[] = []
  let current = state
  for (let now = from; now <= to; now += MINUTE) {
    if (lookAroundDueAt({ id: botId, lookAround }, current, now) !== null) {
      started.push(now)
      current = looked(current, now)
    }
  }
  return started
}

afterEach(() => vi.unstubAllEnvs())

it('looks once at every slot of a short custom interval, however late the bot’s spread', () => {
  let index = 0
  while (lookAroundSpreadMs(`bot-${index}`) !== 19 * MINUTE) {
    index += 1
  }
  const setting: BotLookAround = {
    ...LOOK_AROUND_DEFAULTS,
    weekdaysOnly: false,
    custom: { on: true, intervalMinutes: 30, from: '09:00', to: '10:00' }
  }
  const at = (hour: number, minute: number): number => new Date(2026, 11, 2, hour, minute).getTime()
  const armed = { ...EMPTY_BOT_LOOK, armedAt: new Date(2026, 1, 1).getTime() }
  expect(starts(`bot-${index}`, setting, armed, at(8, 55), at(12, 0))).toEqual([
    at(9, 19),
    at(9, 49),
    at(10, 19)
  ])
})

it('reads the hours and weekdays on the owner’s clock, not the host’s', () => {
  vi.stubEnv('TZ', 'America/New_York')
  const setting = { ...LOOK_AROUND_DEFAULTS, weekdaysOnly: true, timeZone: 'Asia/Shanghai' }
  // Friday 19:00 to Monday 09:00 in Shanghai; Monday 08:13 there is still Sunday on the host.
  const armed = { ...EMPTY_BOT_LOOK, armedAt: Date.UTC(2026, 10, 1) }
  const friday = looked(armed, Date.UTC(2026, 11, 4, 8, 13))
  // bot-4 starts 13 minutes after each slot.
  expect(
    starts('bot-4', setting, friday, Date.UTC(2026, 11, 4, 11, 0), Date.UTC(2026, 11, 7, 1, 0))
  ).toEqual([Date.UTC(2026, 11, 4, 12, 13), Date.UTC(2026, 11, 7, 0, 13)])
})
