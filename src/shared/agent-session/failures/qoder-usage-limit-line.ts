import {
  usageLimitResetsAt,
  type AgentSessionUsageLimit
} from '#shared/agent-session/failures/agent-session-usage-limit'

// Qoder CLI 1.2.6 quota messages:
//   en:    "Usage limit reached for {model}." / "Access resets at {time}."
//   zh-CN: "{model} 的用量已达上限。" / "访问额度将于 {time} 重置。"
const EN_QODER_LIMIT =
  /^Usage limit reached for [^\s.:：,，;；!?！？](?:(?:[^\r\n.:：,，;；!?！？]|\.(?=\S)){0,78}[^\s.:：,，;；!?！？])?(?:\.(?=\s|$)|(?=\s*(?:\r?\n|\u00b7)|$))(?:\s*(?:\r?\n\s*|\u00b7\s*)|\s+)(?:Access resets at ([^\r\n]+?)\.?)$|^Usage limit reached for [^\s.:：,，;；!?！？](?:(?:[^\r\n.:：,，;；!?！？]|\.(?=\S)){0,78}[^\s.:：,，;；!?！？])?\.?$/i

const ZH_QODER_LIMIT =
  /^[^\s.:：,，;；!?！？](?:(?:[^\r\n.:：,，;；!?！？]|\.(?=\S)){0,78}[^\s.:：,，;；!?！？])?\s*的用量已达上限[。.]?(?:\s*(?:\r?\n\s*|\u00b7\s*)?访问额度将于\s*([^\r\n]+?)\s*重置[。.]?)?$/

const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i
const NUMERIC_DATE_TIME = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ]+)(.+)$/i
const ZH_DATE_TIME = /^(?:(\d{4})年\s*)?(\d{1,2})月(\d{1,2})日\s*(.+)$/
const EN_DATE_TIME = /^([A-Za-z]{3,9})\s+(\d{1,2})(?:,\s*(\d{4}))?(?:,?\s+at\s+|,\s*|\s+)(.+)$/i
const CLOCK_TIME = /^(?:(上午|下午)\s*)?(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?(?:\s*(am|pm))?$/i
const TRAILING_ZONE = /\s+(?:\(([^)]+)\)|(UTC|GMT))$/i

const MONTHS: readonly string[] = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december'
]

function parseMonthName(raw: string): number | undefined {
  const lower = raw.toLowerCase()
  const idx = MONTHS.findIndex((name) => name === lower || name.slice(0, 3) === lower)
  return idx !== -1 ? idx : undefined
}

const DAY_MS = 24 * 60 * 60 * 1000

type WallClock = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

function matchQoderLimit(trimmed: string): { resetText: string | undefined } | null {
  const en = EN_QODER_LIMIT.exec(trimmed)
  if (en) {
    return { resetText: en[1]?.trim() }
  }
  const zh = ZH_QODER_LIMIT.exec(trimmed)
  if (zh) {
    return { resetText: zh[1]?.trim() }
  }
  return null
}

/** Recognizes Qoder CLI's English and zh-CN usage-limit messages without recalculating reset time. */
export function isQoderUsageLimitLine(text: string): boolean {
  return matchQoderLimit(text.trim()) !== null
}

/** Parses Qoder CLI's English or zh-CN quota message into a usage limit with optional reset time. */
export function qoderUsageLimitLine(text: string, now: number): AgentSessionUsageLimit | null {
  const matched = matchQoderLimit(text.trim())
  if (!matched) {
    return null
  }
  const resetsAt = matched.resetText
    ? usageLimitResetsAt(parseQoderResetTime(matched.resetText, now), now)
    : undefined
  return resetsAt !== undefined ? { resetsAt } : {}
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 0 || month > 11 || day < 1 || day > 31) {
    return false
  }
  const date = new Date(Date.UTC(year, month, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month && date.getUTCDate() === day
}

function parseClockTime(text: string): { hour: number; minute: number; second: number } | null {
  const match = CLOCK_TIME.exec(text.trim())
  if (!match) {
    return null
  }
  const [, zhMeridiem, hourText, minuteText, secondText, enMeridiem] = match
  if (zhMeridiem && enMeridiem) {
    return null
  }
  const rawHour = Number(hourText)
  const minute = minuteText !== undefined ? Number(minuteText) : 0
  const second = secondText !== undefined ? Number(secondText) : 0
  if (minute > 59 || second > 59) {
    return null
  }
  if (enMeridiem) {
    if (rawHour < 1 || rawHour > 12) {
      return null
    }
    return {
      hour: (rawHour % 12) + (enMeridiem.toLowerCase() === 'pm' ? 12 : 0),
      minute,
      second
    }
  }
  if (zhMeridiem) {
    if (zhMeridiem === '下午' && rawHour >= 13 && rawHour <= 23) {
      return { hour: rawHour, minute, second }
    }
    if (rawHour < 1 || rawHour > 12) {
      return null
    }
    return { hour: (rawHour % 12) + (zhMeridiem === '下午' ? 12 : 0), minute, second }
  }
  if (minuteText === undefined || rawHour > 23) {
    return null
  }
  return { hour: rawHour, minute, second }
}

function parseQoderResetTime(raw: string, now: number): number | undefined {
  const cleaned = raw
    .trim()
    .replace(/[。.]+$/, '')
    .trim()
  const iso = ISO_DATE_TIME.exec(cleaned)
  if (iso) {
    const year = Number(iso[1])
    const month = Number(iso[2]) - 1
    const day = Number(iso[3])
    const hour = Number(iso[4])
    const minute = Number(iso[5])
    const second = iso[6] !== undefined ? Number(iso[6]) : 0
    if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
      return undefined
    }
    const parsed = Date.parse(cleaned)
    return Number.isFinite(parsed) && parsed > now ? parsed : undefined
  }

  let body = cleaned
  let zone: string | undefined
  const zoneMatch = TRAILING_ZONE.exec(body)
  if (zoneMatch) {
    zone = (zoneMatch[1] ?? zoneMatch[2])?.trim()
    if (!zone || /^[+-]/.test(zone)) {
      return undefined
    }
    body = body.slice(0, zoneMatch.index).trim()
  }

  let year: number | undefined
  let month: number | undefined
  let day: number | undefined
  let timeText = body

  const numeric = NUMERIC_DATE_TIME.exec(body)
  const zhDate = !numeric ? ZH_DATE_TIME.exec(body) : null
  const enDate = !numeric && !zhDate ? EN_DATE_TIME.exec(body) : null
  if (numeric) {
    year = Number(numeric[1])
    month = Number(numeric[2]) - 1
    day = Number(numeric[3])
    timeText = numeric[4]
  } else if (zhDate) {
    year = zhDate[1] ? Number(zhDate[1]) : undefined
    month = Number(zhDate[2]) - 1
    day = Number(zhDate[3])
    timeText = zhDate[4]
  } else if (enDate) {
    const parsedMonth = parseMonthName(enDate[1])
    if (parsedMonth === undefined) {
      return undefined
    }
    year = enDate[3] ? Number(enDate[3]) : undefined
    month = parsedMonth
    day = Number(enDate[2])
    timeText = enDate[4]
  }

  const time = parseClockTime(timeText)
  if (!time) {
    return undefined
  }
  return resolveWallClockReset({ year, month, day, ...time }, zone, now)
}

function resolveWallClockReset(
  input: {
    year?: number
    month?: number
    day?: number
    hour: number
    minute: number
    second: number
  },
  zone: string | undefined,
  now: number
): number | undefined {
  try {
    const format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric'
    })
    const today = zonedDate(format, now)
    const hasExplicitDate = input.month !== undefined && input.day !== undefined
    const clock: WallClock = {
      year: input.year ?? today.year,
      month: input.month ?? today.month,
      day: input.day ?? today.day,
      hour: input.hour,
      minute: input.minute,
      second: input.second
    }
    if (!isValidCalendarDate(clock.year, clock.month, clock.day)) {
      return undefined
    }
    const { matches, gapThreshold } = zonedMatches(format, clock)
    const next = matches.find((at) => at > now)
    if (next !== undefined) {
      return next
    }
    if (hasExplicitDate) {
      if (input.year !== undefined || (matches.length === 0 && now < gapThreshold)) {
        return undefined
      }
      const nextYear = { ...clock, year: clock.year + 1 }
      return isValidCalendarDate(nextYear.year, nextYear.month, nextYear.day)
        ? zonedMatches(format, nextYear).matches.find((at) => at > now)
        : undefined
    }
    if (matches.length === 0 && now < gapThreshold) {
      return undefined
    }
    const tomorrow = new Date(wallEpoch(clock) + DAY_MS)
    return zonedMatches(format, {
      year: tomorrow.getUTCFullYear(),
      month: tomorrow.getUTCMonth(),
      day: tomorrow.getUTCDate(),
      hour: clock.hour,
      minute: clock.minute,
      second: clock.second
    }).matches.find((at) => at > now)
  } catch {
    return undefined
  }
}

function zonedDate(format: Intl.DateTimeFormat, epoch: number): WallClock {
  const parts = format.formatToParts(epoch)
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value)
  return {
    year: part('year'),
    month: part('month') - 1,
    day: part('day'),
    hour: part('hour'),
    minute: part('minute'),
    second: part('second')
  }
}

function wallEpoch(clock: WallClock): number {
  return Date.UTC(clock.year, clock.month, clock.day, clock.hour, clock.minute, clock.second)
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
      seen.minute === clock.minute &&
      seen.second === clock.second
    ) {
      matches.push(at)
    }
  }
  return {
    matches: matches.sort((a, b) => a - b),
    gapThreshold: after > before ? wall - before : Infinity
  }
}
