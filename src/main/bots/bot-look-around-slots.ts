// The slots a Look around schedule lists: each time on its schedule-local dates, stepping around
// clock changes and weekends. Only geometry; which slot is owed is bot-look-around-schedule's.
import {
  automationScheduleCalendar,
  type ScheduleCalendar
} from '../../shared/automations/scheduling/automation-schedule-calendar'
import type { BotLookAround } from '../../shared/bots/bot-look-around'
import { lookAroundTimes, lookAroundZone } from '../../shared/bots/bot-look-around-times'

/** Far enough back and ahead to cross a long weekend for a weekdays-only schedule. */
const SCAN_DAYS = 8
const MINUTE_MS = 60_000
/** No clock skips more than two hours. */
const GAP_STEPS_MAX = 120

/** Each listed time once per schedule-local date: a time a spring-forward skips runs at the first
 *  instant after the gap (never on the date before, for a gap at midnight), and a time a fall-back
 *  repeats runs at its first occurrence. */
function slotsOnDay(setting: BotLookAround, calendar: ScheduleCalendar, day: number): number[] {
  const weekday = calendar.fields(day).weekday
  if (setting.weekdaysOnly && (weekday === 0 || weekday === 6)) {
    return []
  }
  return lookAroundTimes(setting).map((time) => {
    const [hour = 0, minute = 0] = time.split(':').map(Number)
    let at = calendar.atTime(day, hour, minute)
    if (wallMinutes(calendar.fields(at)) !== hour * 60 + minute) {
      // In a gap the calendar moves the time forward by the gap; step back to where the gap ends,
      // which is no earlier than the date's own first instant.
      for (let step = 0; step < GAP_STEPS_MAX; step += 1) {
        const before = at - MINUTE_MS
        if (before < day || wallMinutes(calendar.fields(before)) <= hour * 60 + minute) {
          break
        }
        at = before
      }
    }
    return at
  })
}

function wallMinutes(wall: { hour: number; minute: number }): number {
  return wall.hour * 60 + wall.minute
}

/** Slots on the days from `from` stepping by `step`, nearest first. */
export function* slotsFrom(
  setting: BotLookAround,
  from: number,
  step: 1 | -1,
  days = SCAN_DAYS
): Generator<number> {
  const calendar = automationScheduleCalendar(lookAroundZone(setting))
  let day = calendar.startOfDay(from)
  for (let index = 0; index <= days; index += 1) {
    const slots = slotsOnDay(setting, calendar, day).sort((a, b) => (step === 1 ? a - b : b - a))
    yield* slots
    day = calendar.addDays(day, step)
  }
}

export function latestLookSlot(setting: BotLookAround, now: number): number | null {
  for (const slot of slotsFrom(setting, now, -1)) {
    if (slot <= now) {
      return slot
    }
  }
  return null
}

export function nextLookSlot(setting: BotLookAround, after: number): number | null {
  for (const slot of slotsFrom(setting, after, 1)) {
    if (slot > after) {
      return slot
    }
  }
  return null
}

/** Whether `at` is one of the schedule's slots as it stands now. */
export function isCurrentSlot(setting: BotLookAround, at: number): boolean {
  const calendar = automationScheduleCalendar(lookAroundZone(setting))
  return slotsOnDay(setting, calendar, calendar.startOfDay(at)).includes(at)
}

/** Each listed time's last `count` slots at or before `until`, over scheduled days only (a weekend
 *  never breaks a weekdays-only streak), newest first; keyed by the listed time. */
export function recentSlotsByTime(
  setting: BotLookAround,
  until: number,
  count: number
): Map<string, number[]> {
  const calendar = automationScheduleCalendar(lookAroundZone(setting))
  const times = lookAroundTimes(setting)
  const byTime = new Map<string, number[]>(times.map((time) => [time, []]))
  // A weekdays-only schedule needs at most 7 calendar days per 5 slots of one time.
  const days = Math.ceil(count * 1.5) + 3
  let day = calendar.startOfDay(until)
  for (let index = 0; index <= days; index += 1) {
    const slots = slotsOnDay(setting, calendar, day)
    times.forEach((time, position) => {
      const slot = slots[position]
      const list = byTime.get(time)
      if (slot !== undefined && slot <= until && list && list.length < count) {
        list.push(slot)
      }
    })
    day = calendar.addDays(day, -1)
  }
  return byTime
}
