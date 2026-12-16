// Carry provider usage-limit facts; each reader formats resets in its own clock.

/** `session`: the rolling few-hour limit. `weekly`: the account's weekly limit. `weeklyModel`: a
 *  weekly limit on one model. `credits`: paid usage beyond the plan ran out. */
export const AGENT_SESSION_USAGE_LIMIT_WINDOWS = [
  'session',
  'weekly',
  'weeklyModel',
  'credits'
] as const
export type AgentSessionUsageLimitWindow = (typeof AGENT_SESSION_USAGE_LIMIT_WINDOWS)[number]

export type AgentSessionUsageLimit = {
  window?: AgentSessionUsageLimitWindow
  /** Epoch ms. Absent when the provider gave none, or any limit it hit had none. */
  resetsAt?: number
}

/** Past this, a reset time is not one a person waits for, so the words leave it out. */
const MAX_RESET_WAIT_MS = 31 * 24 * 60 * 60 * 1000

/** A reset time worth saying, as epoch ms: finite, positive and within a month of `now`. */
export function usageLimitResetsAt(value: unknown, now: number): number | undefined {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value - now <= MAX_RESET_WAIT_MS
    ? value
    : undefined
}

/** The model family a per-model limit counts against, from the chat's model (`claude-fable-5-2` is
 *  `Fable`); undefined when the model names no family with its own limit. */
export function usageLimitModelFamily(model: string | undefined): string | undefined {
  const family = /(?:^|[-\s])(fable|opus|sonnet|haiku)(?=$|[-\s\d[])/i.exec(
    model?.trim() ?? ''
  )?.[1]
  return family ? family[0].toUpperCase() + family.slice(1).toLowerCase() : undefined
}

/** A limit as a reader meets it; undefined when it names nothing this build knows. */
export function readAgentSessionUsageLimit(value: unknown): AgentSessionUsageLimit | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }
  const record: Record<string, unknown> = { ...value }
  const window = AGENT_SESSION_USAGE_LIMIT_WINDOWS.find((known) => known === record.window)
  const resetsAt =
    typeof record.resetsAt === 'number' && Number.isFinite(record.resetsAt) && record.resetsAt > 0
      ? record.resetsAt
      : undefined
  return window || resetsAt
    ? { ...(window ? { window } : {}), ...(resetsAt ? { resetsAt } : {}) }
    : undefined
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000

/** True when `resetsAt` falls on the same local calendar day as `now`. */
export function isUsageLimitResetToday(resetsAt: number, now: number = Date.now()): boolean {
  return new Date(resetsAt).toDateString() === new Date(now).toDateString()
}

/** A reset time in the reader's own clock: the time alone today, else with its day.
 *  When `options.short` is true, another day within 7 days uses weekday + time (e.g. "Mon 1:13 AM"). */
export function formatUsageLimitResetClock(
  resetsAt: number,
  now: number = Date.now(),
  locale?: string,
  options?: { hour24?: boolean; short?: boolean }
): string {
  const at = new Date(resetsAt)
  const today = isUsageLimitResetToday(resetsAt, now)
  const timeFormat: Intl.DateTimeFormatOptions = options?.hour24
    ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
    : { hour: 'numeric', minute: '2-digit' }
  if (today) {
    return new Intl.DateTimeFormat(locale, timeFormat).format(at)
  }
  if (options?.short && resetsAt >= now && resetsAt - now < SEVEN_DAYS_MS) {
    const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(at)
    const time = new Intl.DateTimeFormat(locale, timeFormat).format(at)
    return `${weekday} ${time}`
  }
  return new Intl.DateTimeFormat(
    locale,
    options?.short
      ? { month: 'short', day: 'numeric', ...timeFormat }
      : { weekday: 'short', month: 'short', day: 'numeric', ...timeFormat }
  ).format(at)
}
