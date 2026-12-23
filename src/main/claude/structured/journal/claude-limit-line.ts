import {
  usageLimitFromBlockers,
  usageLimitResetsAt,
  type AgentSessionUsageLimit,
  type AgentSessionUsageLimitBlocker
} from '../../../../shared/agent-session/failures/agent-session-usage-limit'

// The CLI's own limit line when it sends no typed api_error: older builds' "Claude AI usage limit
// reached|<epoch s>", and "You've hit your session limit · resets 3pm (America/New_York)", whose
// reset is "3pm" or "3:30pm" within a day, else "Nov 20, 3pm" or "Nov 20 at 3pm" (a year when not
// this one).
const LEGACY_LIMIT = /^Claude AI usage limit reached\|(\d{9,11})\s*$/i
const HIT_LIMIT = /^You(?:'|\u2019)ve hit your ((?:[\w-]+ )*)limit\b/i
// The whole sentence, not just its leading words: after the meter phrase the line ends or
// states its reset. Prose like "…limit? No, this request was overloaded." must not pass.
const HIT_LINE = /^You(?:'|\u2019)ve hit your ((?:[\w-]+ )*)limit(?: ?· ?resets .+)?$/i
const LIMIT_METERS = new Map([
  ['session', 'five_hour'],
  ['weekly', 'seven_day'],
  ['fable', 'seven_day_overage_included'],
  ['opus', 'seven_day_opus'],
  ['sonnet', 'seven_day_sonnet'],
  // The 429-wrapped CLI line words it as "5-hour"; the meter pins the same session blocker
  // the rate_limit_events for it use.
  ['5-hour', 'five_hour']
])
// A failed 429 repeats the quota line behind the CLI's rejection prefix, and gateways prepend
// their own labels and append an error trailer; the sentence inside is the line this file parses.
const CLI_REJECTED_PREFIX = /^API Error: Request rejected \(429\) · ?/
const LABELS_BEFORE_LINE = /^(?:[^:\n]{1,64}: ){1,3}(?=You(?:'|\u2019)ve hit your )/
const GATEWAY_TRAILER = / \(HTTP \d{3}(?:, [^()]+)?\)$/
// Gateway labels before a legacy quota line: the label colon run sits where the
// "You've hit your" lookahead of LABELS_BEFORE_LINE sits for that sentence.
const LABELS_BEFORE_LEGACY = /^(?:[^:\n]{1,64}: ){1,3}(?=Claude AI usage limit reached\|)/
type ClaudeScope = Extract<AgentSessionUsageLimitBlocker, { provider: 'claude' }>['scope']
export const CLAUDE_LIMIT_SCOPES = new Map<string, ClaudeScope>([
  ['five_hour', '5h'],
  ['seven_day', '7d'],
  ['seven_day_opus', 'ordinaryWeekly'],
  ['seven_day_sonnet', 'ordinaryWeekly'],
  ['seven_day_overage_included', 'fableWeekly'],
  ['overage', 'credits']
])
const RESET =
  /\bresets (?:([A-Z][a-z]{2}) (\d{1,2})(?:, (\d{4}))?(?:,| at) )?(\d{1,2})(?::(\d{2}))? ?(am|pm)\b(?: \(([^)]+)\))?/i
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAY_MS = 24 * 60 * 60 * 1000

/** Only for text the CLI sent as a rate-limit error or failed result, never for prose. */
export function claudeLimitLine(text: string, now: number): AgentSessionUsageLimit | null {
  const trimmed = unwrappedLimitLine(text)
  const legacy = LEGACY_LIMIT.exec(trimmed)?.[1]
  if (legacy) {
    const resetsAt = usageLimitResetsAt(Number(legacy) * 1000, now)
    return resetsAt ? { resetsAt } : {}
  }
  const meter = hitLimitMeter(trimmed)
  if (meter === null) {
    return null
  }
  const scope = meter && CLAUDE_LIMIT_SCOPES.get(meter)
  const resetsAt = usageLimitResetsAt(claudeResetAt(trimmed, now), now)
  return (
    usageLimitFromBlockers([{ provider: 'claude', scope, resetsAt }]) ??
    (resetsAt ? { resetsAt } : {})
  )
}

/** The rate-limit meter a limit line names, so later rate_limit_events for it clear its refusal. */
export function claudeLimitLineMeter(text: string): string | undefined {
  return hitLimitMeter(unwrappedLimitLine(text)) ?? undefined
}

/** The quota line behind a CLI 429 prefix, gateway labels and an HTTP trailer; the trimmed text
 *  itself when it already is one. Nothing is stripped unless what remains is a recognized line. */
function unwrappedLimitLine(text: string): string {
  const trimmed = text.trim()
  if (
    LEGACY_LIMIT.test(trimmed) ||
    hitLimitMeter(trimmed) !== null ||
    !(
      CLI_REJECTED_PREFIX.test(trimmed) ||
      LABELS_BEFORE_LINE.test(trimmed) ||
      LABELS_BEFORE_LEGACY.test(trimmed) ||
      GATEWAY_TRAILER.test(trimmed)
    )
  ) {
    return trimmed
  }
  const stripped = GATEWAY_TRAILER[Symbol.replace](
    trimmed
      .replace(CLI_REJECTED_PREFIX, '')
      .replace(LABELS_BEFORE_LINE, '')
      .replace(LABELS_BEFORE_LEGACY, ''),
    ''
  )
  return LEGACY_LIMIT.test(stripped) || hitLimitMeter(stripped) !== null ? stripped.trim() : trimmed
}

/** The meter a "You've hit your … limit" line names; null when the text is no such line.
 *  The whole text must read as the sentence: its tail is either the reset clause or nothing. */
function hitLimitMeter(trimmed: string): string | undefined | null {
  const hit = HIT_LIMIT.exec(trimmed)?.[1]
  if (hit === undefined || !HIT_LINE.test(trimmed)) {
    return null
  }
  return LIMIT_METERS.get(hit.toLowerCase().trim())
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
