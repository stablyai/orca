import {
  usageLimitFromBlockers,
  usageLimitResetsAt,
  type AgentSessionUsageLimit
} from '../../../../shared/agent-session/failures/agent-session-usage-limit'

// The CLI's own limit line when it sends no typed api_error: older builds' "Claude AI usage limit
// reached|<epoch s>", and "You've hit your session limit · resets 3pm (America/New_York)", whose
// reset is "3pm" or "3:30pm" within a day, else "Nov 20, 3pm" or "Nov 20 at 3pm" (a year when not
// this one).
const LEGACY_LIMIT = /^Claude AI usage limit reached\|(\d{9,11})\s*$/i
const HIT_LIMIT = /^You(?:'|\u2019)ve hit your ((?:[\w-]+ )*)limit\b/i
const LIMIT_SCOPES = new Map([
  ['session', '5h'],
  ['weekly', '7d'],
  ['fable', 'fableWeekly']
])
const RESET =
  /\bresets (?:([A-Z][a-z]{2}) (\d{1,2})(?:, (\d{4}))?(?:,| at) )?(\d{1,2})(?::(\d{2}))? ?(am|pm)\b(?: \(([^)]+)\))?/i
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAY_MS = 24 * 60 * 60 * 1000

/** Only for text the CLI sent as a rate-limit error or failed result, never for prose. */
export function claudeLimitLine(text: string, now: number): AgentSessionUsageLimit | null {
  const trimmed = text.trim()
  const legacy = LEGACY_LIMIT.exec(trimmed)?.[1]
  if (legacy) {
    const resetsAt = usageLimitResetsAt(Number(legacy) * 1000, now)
    return resetsAt ? { resetsAt } : {}
  }
  const hit = HIT_LIMIT.exec(trimmed)?.[1]
  if (hit === undefined) {
    return null
  }
  const scope = LIMIT_SCOPES.get(hit.toLowerCase().trim())
  const resetsAt = usageLimitResetsAt(claudeResetAt(trimmed, now), now)
  return (
    usageLimitFromBlockers([{ provider: 'claude', scope, resetsAt }]) ??
    (resetsAt ? { resetsAt } : {})
  )
}

/** The line's reset as epoch ms, read in the zone it names, else this machine's (the CLI's own). */
function claudeResetAt(text: string, now: number): number | undefined {
  const match = RESET.exec(text)
  if (!match) {
    return undefined
  }
  const [, monthName, dayText, yearText, hourText, minuteText, meridiem, zone] = match
  const hour12 = Number(hourText)
  const minute = minuteText ? Number(minuteText) : 0
  if (hour12 < 1 || hour12 > 12 || minute > 59 || /^[+-]/.test(zone ?? '')) {
    return undefined
  }
  const hour = (hour12 % 12) + (meridiem?.toLowerCase() === 'pm' ? 12 : 0)
  try {
    const format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric'
    })
    const today = zonedDate(format, now)
    const clock = {
      year: yearText ? Number(yearText) : today.year,
      month: monthName ? MONTHS.indexOf(monthName.toLowerCase()) : today.month,
      day: dayText ? Number(dayText) : today.day,
      hour,
      minute
    }
    const wall = wallEpoch(clock)
    const date = new Date(wall)
    if (
      date.getUTCFullYear() !== clock.year ||
      date.getUTCMonth() !== clock.month ||
      date.getUTCDate() !== clock.day
    ) {
      return undefined
    }
    const { matches, gapThreshold } = zonedMatches(format, clock)
    const next = matches.find((at) => at > now)
    if (next !== undefined || monthName || (matches.length === 0 && now < gapThreshold)) {
      return next
    }
    const tomorrow = new Date(wall + DAY_MS)
    return zonedMatches(format, {
      year: tomorrow.getUTCFullYear(),
      month: tomorrow.getUTCMonth(),
      day: tomorrow.getUTCDate(),
      hour,
      minute
    }).matches.find((at) => at > now)
  } catch {
    return undefined
  }
}

type WallClock = { year: number; month: number; day: number; hour: number; minute: number }

function zonedDate(format: Intl.DateTimeFormat, epoch: number): WallClock {
  const parts = format.formatToParts(epoch)
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value)
  return {
    year: part('year'),
    month: part('month') - 1,
    day: part('day'),
    hour: part('hour'),
    minute: part('minute')
  }
}

function wallEpoch(clock: WallClock): number {
  return Date.UTC(clock.year, clock.month, clock.day, clock.hour, clock.minute)
}

function zonedMatches(format: Intl.DateTimeFormat, clock: WallClock) {
  const wall = wallEpoch(clock)
  const offsetAt = (at: number) => wallEpoch(zonedDate(format, at)) - at
  const before = offsetAt(wall - DAY_MS)
  const after = offsetAt(wall + DAY_MS)
  const matches: number[] = []
  for (const offset of new Set([before, after])) {
    const at = wall - offset
    const seen = zonedDate(format, at)
    if (
      seen.year === clock.year &&
      seen.month === clock.month &&
      seen.day === clock.day &&
      seen.hour === clock.hour &&
      seen.minute === clock.minute
    ) {
      matches.push(at)
    }
  }
  // A skipped minute counts as passed when the earlier offset would have reached it.
  return {
    matches: matches.sort((a, b) => a - b),
    gapThreshold: after > before ? wall - before : Infinity
  }
}
