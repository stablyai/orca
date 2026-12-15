// When a bot's next look is due: its Look around hours, from one interval after its first conversation.
import { scanDayCandidates } from '../../shared/automations/scheduling/automation-schedule-occurrences'
import {
  automationScheduleCalendar,
  type ScheduleCalendar
} from '../../shared/automations/scheduling/automation-schedule-calendar'
import {
  lookAroundIntervalMs,
  lookAroundSlotMinutes,
  type BotLookAround
} from '../../shared/bots/bot-look-around'
import { lastRunStartedAt, slotTaken, type BotLookState } from './bot-look-around-state'
import { usageLimitedUntil } from './bot-look-around-failures'
import { ASLEEP_RETRY_AFTER_MS } from './bot-background-run-history'

/** A look started this soon before a slot, e.g. Look now, stands in for it. */
export const LOOK_RECENT_MS = 60 * 60 * 1000

const DAY_MS = 24 * 60 * 60 * 1000
// A weekday-only schedule has a slot within a week.
const NEXT_SLOT_SCAN_DAYS = 14

/** A look this soon before a slot stands in for it; half an interval at most, so a short
 *  interval still looks at each slot. */
function recentLookMs(setting: BotLookAround): number {
  return Math.min(LOOK_RECENT_MS, lookAroundIntervalMs(setting) / 2)
}

function firstAllowedAt(setting: BotLookAround, armedAt: number): number {
  return armedAt + lookAroundIntervalMs(setting)
}

/** The setting's hours are read on its own zone's clock; one saved without a zone, on this host's. */
function lookAroundCalendar(setting: Pick<BotLookAround, 'timeZone'>): ScheduleCalendar {
  return automationScheduleCalendar(setting.timeZone)
}

function slotsOn(
  setting: Pick<BotLookAround, 'every' | 'custom' | 'weekdaysOnly'>,
  calendar: ScheduleCalendar
): (day: number) => number[] {
  const minutes = lookAroundSlotMinutes(setting)
  return (day) => {
    const { weekday } = calendar.fields(day)
    if (setting.weekdaysOnly && (weekday === 0 || weekday === 6)) {
      return []
    }
    return minutes.map((at) => calendar.atTime(day, Math.floor(at / 60), at % 60))
  }
}

/** The latest slot at or before `now`, no earlier than `armedAt`; null when there is none. */
export function latestLookAroundSlotAtOrBefore(
  setting: BotLookAround,
  armedAt: number,
  now: number
): number | null {
  if (now < armedAt) {
    return null
  }
  const calendar = lookAroundCalendar(setting)
  // Back to armedAt and no further; the two spare days cover partial ends and short DST days.
  const days = Math.ceil((now - armedAt) / DAY_MS) + 2
  const slot = scanDayCandidates(calendar, now, -1, days, slotsOn(setting, calendar))
  return slot !== null && slot >= armedAt ? slot : null
}

/** The first slot after `after`, never before `armedAt`. */
export function nextLookAroundSlotAfter(
  setting: BotLookAround,
  armedAt: number,
  after: number
): number {
  const calendar = lookAroundCalendar(setting)
  const slot = scanDayCandidates(
    calendar,
    Math.max(armedAt - 1, after),
    1,
    NEXT_SLOT_SCAN_DAYS,
    slotsOn(setting, calendar)
  )
  if (slot === null) {
    throw new Error('Unable to compute the next look.')
  }
  return slot
}

/** The slot due now, or null: before its first interval, already looked, or from an earlier day.
 *  A slot the host slept through is caught up on its first awake tick until the next slot, the
 *  same day; a look the host's sleep cut short leaves its slot to be tried again. */
export function lookAroundDueAt(
  setting: BotLookAround,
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
  const slot = latestLookAroundSlotAtOrBefore(setting, state.armedAt, now)
  if (
    slot === null ||
    slot < firstAllowedAt(setting, state.armedAt) ||
    slot < lookAroundCalendar(setting).startOfDay(now) ||
    slot < (setting.since ?? 0) ||
    now < usageLimitedUntil(state.runs, selectedAccount) ||
    slot - lastRunStartedAt(state.runs) < recentLookMs(setting) ||
    slotTaken(state.runs, slot, retrySpacing ? now : Number.POSITIVE_INFINITY)
  ) {
    return null
  }
  return slot
}

/** When the next look starts, for Up next's "Next look"; undefined before the first conversation. */
export function lookAroundNextAt(
  setting: BotLookAround,
  state: BotLookState,
  now: number,
  selectedAccount?: string
): number | undefined {
  if (state.armedAt === undefined) {
    return undefined
  }
  // A usage limit holds looks until its reset, which then catches up a slot still owed that day.
  const until = usageLimitedUntil(state.runs, selectedAccount)
  // A slot within `recentLookMs` of the last look is skipped (see `lookAroundDueAt`), so it is never next.
  const after = Math.max(
    now,
    firstAllowedAt(setting, state.armedAt) - 1,
    until,
    lastRunStartedAt(state.runs) + recentLookMs(setting) - 1
  )
  const next = nextLookAroundSlotAfter(setting, state.armedAt, after)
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
      lookAroundDueAt(setting, state, at, true, selectedAccount) !== null
  )
  return catchUp ?? next
}
