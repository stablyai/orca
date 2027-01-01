import { isPlainRecord } from '#shared/validation/plain-record'
import {
  usageLimitFromBlockers,
  usageLimitResetsAt,
  type AgentSessionUsageLimit,
  type AgentSessionUsageLimitBlocker
} from '#shared/agent-session/failures/agent-session-usage-limit'

// The CLI's own limit line when it sends no typed api_error: older builds' "Claude AI usage limit
// reached|<epoch s>", and "You've hit your session limit · resets 3pm (America/New_York)", whose
// reset is "3pm" or "3:30pm" within a day, else "Nov 20, 3pm" or "Nov 20 at 3pm" (a year when not
// this one).
const LEGACY_LIMIT = /^Claude AI usage limit reached\|(\d{9,11})\s*$/i
const HIT_LIMIT = /^You(?:'|\u2019)ve hit your ((?:[\w-]+ )*)limit\b/i
// Inside a CLI 429 wrapper, the remainder must read as a named limit sentence, not prose or throttles.
const WRAPPED_HIT_LINE =
  /^You(?:'|\u2019)ve hit your (?:(?:session|5-hour|weekly|fable|opus|sonnet|usage|(?:monthly )?spend) )?limit(?: ?\u00b7 ?resets (?:[A-Z][a-z]{2} \d{1,2}(?:, \d{4})?(?:,| at) )?\d{1,2}(?::\d{2})? ?(?:am|pm)\b(?: \([^)]+\))?)?(?: ?\u00b7 ?\/(?:usage-credits|upgrade)(?: [^\n\u00b7]+)?)?\.?$/i
const LIMIT_METERS = new Map([
  ['session', 'five_hour'],
  ['5-hour', 'five_hour'],
  ['weekly', 'seven_day'],
  ['fable', 'seven_day_overage_included'],
  ['opus', 'seven_day_opus'],
  ['sonnet', 'seven_day_sonnet']
])
// Failed 429s wrap the limit line behind the CLI's own prefix; gateways may prepend up to three
// colon-delimited labels, add an allowance note or reset-after telemetry line, and append an HTTP
// 429 error trailer (optionally followed by a trailing period).
const CLI_429_PREFIX = /^API Error: Request rejected \(429\) \u00b7 */
const GATEWAY_LABELS =
  /^(?:[^\s:\n(),][^:\n(),]{0,63}: ){1,3}(?=You(?:'|\u2019)ve hit your |Claude AI usage limit reached\|)/i
const NON_429_HTTP_STATUS = /\bHTTP(?:\/\d(?:\.\d)?)?\s+(?!429\b)\d{3}\b/i
const GATEWAY_TRAILER = / \(HTTP (\d{3})(?:, [^()]+)?\)\.?$/
const GATEWAY_TELEMETRY = /\r?\n[\w.-]+: \(reset after [^()\r\n]+\)\.?$/i
const ALLOWANCE_NOTE = / \(out of its allowance: [^()\r\n]+\)\.?$/i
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
const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS

/** The account limit Claude says it is waiting out before it retries by itself. */
export function claudeRetryUsageLimit(
  value: unknown,
  now: number
): AgentSessionUsageLimit | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const { rate_limit_type: type, resets_at: seconds } = value
  const scope = typeof type === 'string' ? CLAUDE_LIMIT_SCOPES.get(type) : undefined
  const resetsAt = typeof seconds === 'number' ? usageLimitResetsAt(seconds * 1000, now) : undefined
  return (
    usageLimitFromBlockers([{ provider: 'claude', scope, resetsAt }]) ??
    (resetsAt === undefined ? {} : { resetsAt })
  )
}

/** Only for text the CLI sent as a rate-limit error or failed result, never for prose. */
export function claudeLimitLine(text: string, now: number): AgentSessionUsageLimit | null {
  const trimmed = text.trim()
  const line = unwrapCli429LimitLine(trimmed) ?? trimmed
  const legacy = LEGACY_LIMIT.exec(line)?.[1]
  if (legacy) {
    const resetsAt = usageLimitResetsAt(Number(legacy) * 1000, now)
    return resetsAt ? { resetsAt } : {}
  }
  const meter = hitLimitMeter(line)
  if (meter === null) {
    return null
  }
  const scope = meter && CLAUDE_LIMIT_SCOPES.get(meter)
  const resetsAt = usageLimitResetsAt(claudeResetAt(line, now), now)
  return (
    usageLimitFromBlockers([{ provider: 'claude', scope, resetsAt }]) ??
    (resetsAt ? { resetsAt } : {})
  )
}

/** The rate-limit meter a limit line names, so later rate_limit_events for it clear its refusal. */
export function claudeLimitLineMeter(text: string): string | undefined {
  const trimmed = text.trim()
  return hitLimitMeter(unwrapCli429LimitLine(trimmed) ?? trimmed) ?? undefined
}

/** Unwraps a recognized limit line carried inside the CLI's own 429 wrapper; null otherwise. */
function unwrapCli429LimitLine(trimmed: string): string | null {
  if (!CLI_429_PREFIX.test(trimmed)) {
    return null
  }
  let body = trimmed.replace(CLI_429_PREFIX, '')
  const trailer = GATEWAY_TRAILER.exec(body)
  if (trailer) {
    if (trailer[1] !== '429') {
      return null
    }
    body = body.slice(0, trailer.index)
  }
  body = body.replace(GATEWAY_TELEMETRY, '')
  const labels = GATEWAY_LABELS.exec(body)?.[0]
  if (labels && NON_429_HTTP_STATUS.test(labels)) {
    return null
  }
  const candidate = (labels ? body.slice(labels.length) : body)
    .trim()
    .replace(ALLOWANCE_NOTE, '')
    .trim()
  return LEGACY_LIMIT.test(candidate) || WRAPPED_HIT_LINE.test(candidate) ? candidate : null
}

/** The meter a "You've hit your … limit" line names; null when the text is no such line. */
function hitLimitMeter(trimmed: string): string | undefined | null {
  const hit = HIT_LIMIT.exec(trimmed)?.[1]
  return hit === undefined ? null : LIMIT_METERS.get(hit.toLowerCase().trim())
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

/** A limit line that names no known meter, and when it was read. */
export type UnscopedLimitLine = { text: string; at: number }

/** An unscoped line's limit. The attempt's own evidence is exact, so it wins unless the line waits
 *  for a later reset. */
export function unscopedLineLimit(
  { text, at }: UnscopedLimitLine,
  tracked: AgentSessionUsageLimit | null | undefined
): AgentSessionUsageLimit {
  // The line drops seconds, so one read within its own minute would otherwise mean tomorrow.
  const lineReset = claudeLimitLine(text, at - MINUTE_MS)?.resetsAt
  if (tracked && (lineReset === undefined || (tracked.resetsAt ?? 0) >= lineReset)) {
    return tracked
  }
  return claudeLimitLine(text, at) ?? {}
}

// A pool of Claude accounts answers 429 in prose once all of them are spent; no rate_limit_event or
// typed api_error comes with it.
const POOLED_LIMIT = /all available accounts have exhausted a shared session or weekly usage limit/i
const POOLED_RESET = /earliest reset at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z)/i

/** Progress snapshots repeat every failure. Recognize the limit without recalculating its reset. */
export function isClaudeUsageLimitError(text: string): boolean {
  const trimmed = text.trim()
  const line = unwrapCli429LimitLine(trimmed) ?? trimmed
  return LEGACY_LIMIT.test(line) || hitLimitMeter(line) !== null || POOLED_LIMIT.test(trimmed)
}

/** The limit a pooled-accounts 429 names, with its earliest reset when given; null for other text. */
export function claudePooledUsageLimit(text: string, now: number): AgentSessionUsageLimit | null {
  if (!POOLED_LIMIT.test(text)) {
    return null
  }
  const at = POOLED_RESET.exec(text)?.[1]
  const resetsAt = at ? usageLimitResetsAt(Date.parse(at), now) : undefined
  return resetsAt ? { resetsAt } : {}
}
