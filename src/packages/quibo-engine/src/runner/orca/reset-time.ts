import type { Timestamp } from '../../contracts'

// Only a time right after "resets", so a dated reset is not read as today's.
const CLOCK =
  /\bresets?(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?(?:\s*([ap])\.?m\b\.?)?(?![:\d])(?:\s*\(([^)]*)\))?/i
const WAIT =
  /\btry again in\s+(?=\d)(?:(\d+)\s*(?:hours?|hrs?|h)(?![a-z]))?(?:,?\s*(?:and\s+)?(\d+)\s*(?:minutes?|mins?|m)(?![a-z]))?/i
const DAY_MS = 24 * 60 * 60_000

export type StatedReset = { at: Timestamp; zone?: string }

/** The reset a limit message names in words and the zone it was read in, or null. */
export function statedReset(message: string, now: Date, hostZone?: string): StatedReset | null {
  const [, hours, minutes] = WAIT.exec(message) ?? []
  if (hours || minutes) {
    const wait = (Number(hours ?? 0) * 60 + Number(minutes ?? 0)) * 60_000
    return withZone(new Date(now.getTime() + wait).toISOString(), hostZone)
  }
  const clock = CLOCK.exec(message)
  if (!clock) {
    return null
  }
  const [, rawHour, rawMinute, half, zone] = clock
  let hour = Number(rawHour)
  const minute = Number(rawMinute ?? 0)
  if (half) {
    if (hour < 1 || hour > 12) {
      return null
    }
    hour = (hour % 12) + (half.toLowerCase() === 'p' ? 12 : 0)
  } else if (rawMinute === undefined) {
    return null
  }
  if (hour > 23 || minute > 59) {
    return null
  }
  const readIn = zone?.trim() || hostZone
  const next = nextOccurrence(hour, minute, readIn, now)
  return next === null ? null : withZone(new Date(next).toISOString(), readIn)
}

function withZone(at: Timestamp, zone: string | undefined): StatedReset {
  return zone ? { at, zone } : { at }
}

/** The next instant a wall clock in `zone` (default: the runner host's, else this machine's) reads hour:minute. */
function nextOccurrence(
  hour: number,
  minute: number,
  zone: string | undefined,
  now: Date
): number | null {
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric'
    })
  } catch {
    return null
  }
  const wall = (instant: number): number => {
    const parts = Object.fromEntries(
      format.formatToParts(instant).map((part) => [part.type, Number(part.value)])
    )
    return Date.UTC(parts.year!, parts.month! - 1, parts.day, parts.hour, parts.minute)
  }
  const today = new Date(wall(now.getTime()))
  for (let days = 0; days <= 2; days++) {
    const target = Date.UTC(
      today.getUTCFullYear(),
      today.getUTCMonth(),
      today.getUTCDate() + days,
      hour,
      minute
    )
    // The offsets either side of the target cover a daylight-saving change.
    const guesses = [-DAY_MS, DAY_MS].map(
      (shift) => target - (wall(target + shift) - (target + shift))
    )
    const exact = guesses.filter((guess) => wall(guess) === target)
    // A skipped wall time matches neither offset; take the later instant.
    const instants = exact.length > 0 ? exact : [Math.max(...guesses)]
    const future = instants.filter((instant) => instant > now.getTime())
    if (future.length > 0) {
      return Math.min(...future)
    }
  }
  return null
}
