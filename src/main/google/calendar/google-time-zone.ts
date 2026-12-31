// Calendar windows in the calendar's own time zone: "today" is that zone's day, not this host's.

import { hasImpossibleLeadingDate } from '#shared/validation/calendar-date'

const DATE = /^\d{4}-\d{2}-\d{2}$/
/** A wall-clock time without an offset (2026-11-04T10:00), read in the calendar's zone. */
export const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/
const TIME_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i

/** The calendar day (YYYY-MM-DD) an instant falls on in a time zone. */
export function zonedDate(epochMs: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date(epochMs))
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function addDays(date: string, days: number): string {
  const at = new Date(`${date}T12:00:00Z`)
  at.setUTCDate(at.getUTCDate() + days)
  return at.toISOString().slice(0, 10)
}

/** The zone's UTC offset at local midnight, as RFC 3339 writes it (+05:30, -04:00, Z). */
function offsetOn(date: string, timeZone: string): string {
  const midnight = zonedInstant(date, '00:00', timeZone)
  // Where the clocks skip midnight (Beirut, Cairo), the day starts as the old offset reaches 00:00.
  const skipped = midnight + zoneOffsetMs(midnight, timeZone) !== Date.parse(`${date}T00:00:00Z`)
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(new Date(skipped ? midnight - 1 : midnight))
    .find((part) => part.type === 'timeZoneName')?.value
  const offset = name?.replace(/^GMT/, '') ?? ''
  return offset === '' ? 'Z' : offset
}

/** Midnight at the start of a day in the zone, as RFC 3339. */
export function zonedMidnight(date: string, timeZone: string): string {
  return `${date}T00:00:00${offsetOn(date, timeZone)}`
}

/** A --from/--to value as Google takes it: a day (its midnight in the zone; `--to` days are
 *  included), or a time (see timeInstant). */
export function windowBound(value: string, timeZone: string, end: boolean): string | null {
  const trimmed = value.trim()
  if (hasImpossibleLeadingDate(trimmed)) {
    return null
  }
  if (DATE.test(trimmed)) {
    return zonedMidnight(end ? addDays(trimmed, 1) : trimmed, timeZone)
  }
  // Why: a window bound at a skipped clock (02:30 as daylight saving starts) still has a clear
  // edge: the jump, since every instant before it reads earlier and every one after reads later.
  const ms = timeInstant(trimmed, timeZone, 'jump')
  // Why: Google's timeMin/timeMax need RFC 3339; this also turns -0500 into a form it takes.
  return ms === null ? null : new Date(ms).toISOString()
}

/** The instant a time names: a bare wall-clock time is read in the zone, otherwise it needs an
 *  offset. Null when it is neither, or not a real clock time. A clock the zone skips is null too,
 *  unless `skipped` is 'jump', which reads it as the instant the clocks jump past it. */
export function timeInstant(
  value: string,
  timeZone: string,
  skipped: 'reject' | 'jump' = 'reject'
): number | null {
  const local = LOCAL_TIME.exec(value)
  if (local?.[1] && local[2]) {
    const wall = Date.parse(`${local[1]}T${local[2]}Z`)
    // Why: a clock like 25:00 would otherwise reach Intl in zonedWallInstant and throw a RangeError.
    if (Number.isNaN(wall)) {
      return null
    }
    const ms = zonedWallInstant(wall, timeZone)
    // A clock the zone skips (02:30 as daylight saving starts) reads back as another clock.
    if (ms + zoneOffsetMs(ms, timeZone) === wall) {
      return ms
    }
    return skipped === 'jump' ? clockJump(wall, ms, timeZone) : null
  }
  const ms = TIME_WITH_OFFSET.test(value) ? Date.parse(value) : Number.NaN
  return Number.isNaN(ms) ? null : ms
}

/** The first instant whose wall clock reads at or after a skipped `wall`: the clock change itself.
 *  `guess` is zonedWallInstant's answer, which lands on one side of the change. */
function clockJump(wall: number, guess: number, timeZone: string): number {
  const other = wall - zoneOffsetMs(guess, timeZone)
  // A skipped fractional time still resolves to the exact second the clock jumps.
  let before = Math.floor(Math.min(guess, other) / 1000) * 1000
  let after = Math.floor(Math.max(guess, other) / 1000) * 1000
  while (after - before > 1000) {
    const mid = before + Math.floor((after - before) / 2000) * 1000
    if (mid + zoneOffsetMs(mid, timeZone) < wall) {
      before = mid
    } else {
      after = mid
    }
  }
  return after
}

/** How far the zone's wall clock is ahead of UTC at an instant, in ms. */
function zoneOffsetMs(epochMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric'
  }).formatToParts(new Date(epochMs))
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0)
  const wall = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second')
  )
  return wall - Math.floor(epochMs / 1000) * 1000
}

/** The instant a wall-clock time (YYYY-MM-DD, HH:MM) falls on in the zone. */
export function zonedInstant(date: string, time: string, timeZone: string): number {
  return zonedWallInstant(Date.parse(`${date}T${time}Z`), timeZone)
}

/** The zone's wall clock at an instant, as the ms of that clock read in UTC. */
export function zonedWallMs(epochMs: number, timeZone: string): number {
  return epochMs + zoneOffsetMs(epochMs, timeZone)
}

/** The instant `days` later on the same wall clock in the zone; null when the zone skips it. */
export function addZonedDays(epochMs: number, days: number, timeZone: string): number | null {
  // A repeated clock would otherwise come back as its first instant.
  if (days === 0) {
    return epochMs
  }
  const wall = zonedWallMs(epochMs, timeZone) + days * 86_400_000
  const ms = zonedWallInstant(wall, timeZone)
  return zonedWallMs(ms, timeZone) === wall ? ms : null
}

function zonedWallInstant(wall: number, timeZone: string): number {
  // The offset before a rollback gives the first occurrence of a repeated time (RFC 5545 §3.3.5).
  const previousOffset = zoneOffsetMs(wall - 86_400_000, timeZone)
  const candidate = wall - previousOffset
  if (zoneOffsetMs(candidate, timeZone) === previousOffset) {
    return candidate
  }

  const guess = wall - zoneOffsetMs(wall, timeZone)
  return wall - zoneOffsetMs(guess, timeZone)
}

/** 0 for Sunday through 6 for Saturday. */
export function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay()
}
