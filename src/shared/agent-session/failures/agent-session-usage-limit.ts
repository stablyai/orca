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

const CLAUDE_BLOCKER_SCOPES = ['5h', '7d', 'fableWeekly', 'ordinaryWeekly', 'credits'] as const
type ClaudeBlockerScope = (typeof CLAUDE_BLOCKER_SCOPES)[number]

export type AgentSessionUsageLimitBlocker = { resetsAt?: number } & (
  | { provider: 'claude'; scope: ClaudeBlockerScope }
  // An inexact Codex refusal can invalidate an earlier reading, but cannot prove a refill.
  | {
      provider: 'codex'
      scope: 'window'
      minutes: number
      reported?: { binding: string; model: string; inexact?: true }
    }
  | { provider: 'codex'; scope: 'credits' }
)

export type AgentSessionUsageLimit = {
  blockers?: AgentSessionUsageLimitBlocker[]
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

function blockerReset(value: unknown): number | undefined {
  return typeof value === 'number' && value > 0 && value <= 8.64e15 ? value : undefined
}

function readCodexReport(value: unknown) {
  if (
    value &&
    typeof value === 'object' &&
    'binding' in value &&
    'model' in value &&
    typeof value.binding === 'string' &&
    /^[a-f0-9]{64}$/.test(value.binding) &&
    typeof value.model === 'string' &&
    /^[a-zA-Z0-9_.-]{1,128}$/.test(value.model)
  ) {
    return {
      binding: value.binding,
      model: value.model,
      ...('inexact' in value && { inexact: true as const })
    }
  }
  return undefined
}

function readBlocker(value: unknown): AgentSessionUsageLimitBlocker | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const { provider, scope, minutes, resetsAt, reported } = value as Record<string, unknown>
  const time = { resetsAt: blockerReset(resetsAt) }
  if (provider === 'claude') {
    const known = CLAUDE_BLOCKER_SCOPES.find((entry) => entry === scope)
    return known ? { provider, scope: known, ...time } : undefined
  }
  if (provider === 'codex' && scope === 'credits') {
    return { provider, scope, ...time }
  }
  if (provider === 'codex' && scope === 'window' && typeof minutes === 'number') {
    const report = readCodexReport(reported)
    return Number.isSafeInteger(minutes) && minutes > 0
      ? { provider, scope, minutes, ...time, ...(report && { reported: report }) }
      : undefined
  }
  return undefined
}

const CLAUDE_LEGACY_WINDOWS: Record<ClaudeBlockerScope, AgentSessionUsageLimitWindow> = {
  '5h': 'session',
  '7d': 'weekly',
  fableWeekly: 'weeklyModel',
  ordinaryWeekly: 'weeklyModel',
  credits: 'credits'
}

export function usageLimitFromBlockers(
  value: readonly unknown[]
): AgentSessionUsageLimit | undefined {
  if (value.length === 0 || value.length > 8) {
    return undefined
  }
  const byIdentity = new Map<string, AgentSessionUsageLimitBlocker>()
  for (const raw of value) {
    const blocker = readBlocker(raw)
    if (!blocker) {
      return undefined
    }
    const key = `${blocker.provider}:${blocker.scope}:${'minutes' in blocker ? blocker.minutes : ''}`
    const previous = byIdentity.get(key)
    if (previous) {
      if (blocker.provider === 'codex' && blocker.scope === 'window') {
        delete blocker.reported
      }
      blocker.resetsAt =
        Math.max(previous.resetsAt ?? Number.NaN, blocker.resetsAt ?? Number.NaN) || undefined
    }
    if (blocker.resetsAt === undefined) {
      delete blocker.resetsAt
    }
    byIdentity.set(key, blocker)
  }
  const blockers = [...byIdentity.keys()].sort().map((key) => byIdentity.get(key)!)
  const windows = blockers.map(legacyBlockerWindow)
  const window = windows.every((entry) => entry === windows[0]) ? windows[0] : undefined
  const resetsAt = Math.max(...blockers.map((blocker) => blocker.resetsAt ?? Number.NaN))
  return {
    blockers,
    ...(window ? { window } : {}),
    ...(resetsAt ? { resetsAt } : {})
  }
}

// Codex weeks can drift by a minute. A 28-day billing cycle can lose an hour to DST.
const MIN_WEEKLY_WINDOW_MINUTES = 7 * 24 * 60 - 1
const MIN_MONTHLY_WINDOW_MINUTES = 28 * 24 * 60 - 60

export function legacyBlockerWindow(
  blocker: AgentSessionUsageLimitBlocker
): AgentSessionUsageLimitWindow | undefined {
  if (blocker.provider === 'claude') {
    return CLAUDE_LEGACY_WINDOWS[blocker.scope]
  }
  if ('minutes' in blocker) {
    if (blocker.minutes >= MIN_MONTHLY_WINDOW_MINUTES) {
      return undefined
    }
    return blocker.minutes >= MIN_WEEKLY_WINDOW_MINUTES ? 'weekly' : 'session'
  }
  return 'credits'
}

/** A limit as a reader meets it; undefined when it names nothing this build knows. */
export function readAgentSessionUsageLimit(value: unknown): AgentSessionUsageLimit | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }
  const record = value as Record<string, unknown>
  if (Array.isArray(record.blockers)) {
    const exact = usageLimitFromBlockers(record.blockers)
    if (exact) {
      return exact
    }
  }
  const window = AGENT_SESSION_USAGE_LIMIT_WINDOWS.find((known) => known === record.window)
  const resetsAt = blockerReset(record.resetsAt)
  if (window || resetsAt || Object.keys(record).length === 0) {
    return { ...(window ? { window } : {}), ...(resetsAt ? { resetsAt } : {}) }
  }
  return undefined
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
