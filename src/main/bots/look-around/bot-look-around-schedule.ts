// When a bot's next look is due: its Look around hours, from one interval after its first conversation.
import { scanDayCandidates } from '../../../shared/automations/scheduling/automation-schedule-occurrences'
import {
  automationScheduleCalendar,
  type ScheduleCalendar
} from '#shared/automations/scheduling/automation-schedule-calendar'
import { idFraction } from '../../../shared/automations/scheduling/automation-schedule-spread'
import type { Bot } from '../../../shared/bot-types'
import {
  botLookAround,
  lookAroundCustomOf,
  lookAroundIntervalMs,
  lookAroundSlotMinutes,
  type BotLookAround
} from '../../../shared/bots/look-around/bot-look-around'
import { lastRunStartedAt, slotTaken, type BotLookState } from './bot-look-around-state'
import { usageLimitedUntil } from './bot-look-around-failures'
import { ASLEEP_RETRY_AFTER_MS } from '../automations/bot-background-run-history'

/** A look started this soon before a slot, e.g. Look now, stands in for it. */
export const LOOK_RECENT_MS = 60 * 60 * 1000

/** Look around hours fall on :00 for every bot at once; each bot starts up to this much later. */
const MAX_LOOK_SPREAD_MINUTES = 20

const DAY_MS = 24 * 60 * 60 * 1000
// A weekday-only schedule has a slot within a week, so a scan with none in two has none at all.
const SLOT_SCAN_DAYS = 14

/** How long after each slot the bot's look starts, fixed by its id: whole minutes, as its time is shown. */
export function lookAroundSpreadMs(botId: string): number {
  return Math.floor(idFraction(botId) * MAX_LOOK_SPREAD_MINUTES) * 60_000
}

/** A look this soon before a slot stands in for it; half an interval at most, so a short
 *  interval still looks at each slot. */
function recentLookMs(setting: BotLookAround): number {
  return Math.min(LOOK_RECENT_MS, lookAroundIntervalMs(setting) / 2)
}

/** What `recentLookMs` is measured to, after the slot. Custom hours can be 30 minutes apart, so a
 *  late start would take the next slot too: theirs is the start. The presets' stays the slot. */
function recentLookLeadMs(setting: BotLookAround, delay: number): number {
  return lookAroundCustomOf(setting) ? delay : 0
}

function firstAllowedAt(setting: BotLookAround, armedAt: number): number {
  return armedAt + lookAroundIntervalMs(setting)
}

/** The setting's hours are read on its own zone's clock; one saved without a zone, on this host's. */
function lookAroundCalendar(setting: Pick<BotLookAround, 'timeZone'>): ScheduleCalendar {
  return automationScheduleCalendar(setting.timeZone)
}

/** Whether the look for `slot` starts before its day ends. One carried past midnight is a day old
 *  by then (see `lookAroundDueAt`), so it never runs. */
function startsInItsDay(calendar: ScheduleCalendar, slot: number, delay: number): boolean {
  return slot >= calendar.startOfDay(slot + delay)
}

/** The setting's times of day, as "HH:MM", that this bot can never look at. */
export function lookAroundNeverStarts(
  setting: Pick<BotLookAround, 'every' | 'custom'>,
  botId: string
): string[] {
  // Read on a day with no clock change, so the answer is about the times and not a date.
  const calendar = automationScheduleCalendar('UTC')
  const day = calendar.startOfDay(Date.UTC(2000, 0, 5, 12))
  const delay = lookAroundSpreadMs(botId)
  const clock = (value: number): string => String(value).padStart(2, '0')
  return lookAroundSlotMinutes(setting)
    .map((at) => ({ hour: Math.floor(at / 60), minute: at % 60 }))
    .filter(
      ({ hour, minute }) => !startsInItsDay(calendar, calendar.atTime(day, hour, minute), delay)
    )
    .map(({ hour, minute }) => `${clock(hour)}:${clock(minute)}`)
}

function slotsOn(
  setting: Pick<BotLookAround, 'every' | 'custom' | 'weekdaysOnly'>,
  calendar: ScheduleCalendar,
  delay: number
): (day: number) => number[] {
  const minutes = lookAroundSlotMinutes(setting)
  return (day) => {
    const { weekday } = calendar.fields(day)
    if (setting.weekdaysOnly && (weekday === 0 || weekday === 6)) {
      return []
    }
    return minutes
      .map((at) => calendar.atTime(day, Math.floor(at / 60), at % 60))
      .filter((slot) => startsInItsDay(calendar, slot, delay))
  }
}

/** The latest slot at or before `now`, no earlier than `armedAt`; null when there is none. */
function latestLookAroundSlotAtOrBefore(
  setting: BotLookAround,
  armedAt: number,
  now: number,
  delay: number
): number | null {
  if (now < armedAt) {
    return null
  }
  const calendar = lookAroundCalendar(setting)
  // Back to armedAt and no further; the two spare days cover partial ends and short DST days.
  // Capped: hours this bot can never start would otherwise be searched for back to armedAt.
  const days = Math.min(Math.ceil((now - armedAt) / DAY_MS) + 2, SLOT_SCAN_DAYS)
  const slot = scanDayCandidates(calendar, now, -1, days, slotsOn(setting, calendar, delay))
  return slot !== null && slot >= armedAt ? slot : null
}

/** The first slot after `after`, never before `armedAt`; null when none can ever start. */
function nextLookAroundSlotAfter(
  setting: BotLookAround,
  armedAt: number,
  after: number,
  delay: number
): number | null {
  const calendar = lookAroundCalendar(setting)
  return scanDayCandidates(
    calendar,
    Math.max(armedAt - 1, after),
    1,
    SLOT_SCAN_DAYS,
    slotsOn(setting, calendar, delay)
  )
}

/** The slot due now, as its hour on the clock whatever the bot's spread, so a look from before the
 *  spread or inside it still takes its slot. Null: before its start, before its first interval,
 *  already looked, or from an earlier day.
 *  A slot the host slept through is caught up on its first awake tick until the next slot, the
 *  same day; a look the host's sleep cut short leaves its slot to be tried again. */
export function lookAroundDueAt(
  bot: Pick<Bot, 'id' | 'lookAround'>,
  state: BotLookState,
  now: number,
  /** False reads a slot waiting out its retry after a look sleep cut short as due, for Up next. */
  retrySpacing = true,
  /** The bot agent's selected saved account (see `usageLimitedUntil`). */
  selectedAccount?: string
): number | null {
  if (state.armedAt === undefined) {
    return null
  }
  const setting = botLookAround(bot)
  const delay = lookAroundSpreadMs(bot.id)
  const slot = latestLookAroundSlotAtOrBefore(setting, state.armedAt, now - delay, delay)
  if (
    slot === null ||
    slot < firstAllowedAt(setting, state.armedAt) ||
    slot < lookAroundCalendar(setting).startOfDay(now) ||
    slot + delay < (setting.since ?? 0) ||
    now < usageLimitedUntil(state.runs, selectedAccount) ||
    slot + recentLookLeadMs(setting, delay) - lastRunStartedAt(state.runs) <
      recentLookMs(setting) ||
    slotTaken(state.runs, slot, retrySpacing ? now : Number.POSITIVE_INFINITY)
  ) {
    return null
  }
  return slot
}

/** When the next look starts, for Up next's "Next look"; undefined before the first conversation. */
export function lookAroundNextAt(
  bot: Pick<Bot, 'id' | 'lookAround'>,
  state: BotLookState,
  now: number,
  selectedAccount?: string
): number | undefined {
  if (state.armedAt === undefined) {
    return undefined
  }
  const setting = botLookAround(bot)
  const delay = lookAroundSpreadMs(bot.id)
  // A usage limit holds looks until its reset, which then catches up a slot still owed that day.
  const until = usageLimitedUntil(state.runs, selectedAccount)
  // A slot the last look takes or stands in for (see `lookAroundDueAt`) is never next: it takes
  // every slot up to its own start, and stands in for those `recent` after it.
  const recent = recentLookMs(setting) - recentLookLeadMs(setting, delay)
  const after = Math.max(
    now - delay,
    firstAllowedAt(setting, state.armedAt) - 1,
    until - delay,
    lastRunStartedAt(state.runs) + Math.max(recent, 1) - 1
  )
  const slot = nextLookAroundSlotAfter(setting, state.armedAt, after, delay)
  if (slot === null) {
    return undefined
  }
  const next = slot + delay
  if (until === 0) {
    return next
  }
  // The owed slot's catch-up: at the reset, or once its retry spacing ends, unless a new slot
  // comes first.
  const ended = state.runs.findLast((run) => run.endedAt !== undefined)?.endedAt ?? 0
  const catchUp = [until, ended + ASLEEP_RETRY_AFTER_MS].find(
    (at) =>
      at > now &&
      at >= until &&
      at < next &&
      lookAroundDueAt(bot, state, at, true, selectedAccount) !== null
  )
  return catchUp ?? next
}
