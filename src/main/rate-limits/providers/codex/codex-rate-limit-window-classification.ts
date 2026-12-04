export const CODEX_SESSION_WINDOW_MINUTES = 300
export const CODEX_WEEKLY_WINDOW_MINUTES = 10080
export const CODEX_MONTHLY_WINDOW_MINUTES = 43_200
export const CODEX_ACCOUNT_RATE_LIMITS_UPDATED = 'account/rateLimits/updated'

// Older Codex bucket lengths drift by one minute; tolerate that without absorbing other durations.
const CODEX_WINDOW_DURATION_TOLERANCE_MINUTES = 1

export type CodexRateWindowSnapshot = {
  usedPercent?: unknown
  windowDurationMins?: unknown
  resetsAt?: unknown
}

export type CodexRateLimitWindowsSnapshot = {
  limitId?: unknown
  primary?: CodexRateWindowSnapshot | null
  secondary?: CodexRateWindowSnapshot | null
  /** Per-seat monthly spend cap on workspace plans. */
  individualLimit?: {
    remainingPercent?: unknown
    resetsAt?: unknown
  } | null
  /** Pay-as-you-go credit balance, when the app-server reports one. */
  credits?: {
    hasCredits?: boolean
    unlimited?: boolean
    balance?: string | number
  } | null
  /** The account's plan, e.g. "pro"; older app-servers omit it. */
  planType?: unknown
}

export type CodexAccountRateLimits = CodexRateLimitWindowsSnapshot & {
  rateLimitReachedType?: unknown
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : null
}

function isCoreCodexRateLimitBucket(
  value: Record<string, unknown> | null
): value is CodexAccountRateLimits {
  // Model-specific buckets (e.g. Spark) do not describe the account's core session or weekly limits.
  return value !== null && (value.limitId == null || value.limitId === 'codex')
}

export function readCodexAccountRateLimits(payload: unknown): CodexAccountRateLimits | null {
  const root = plainRecord(payload)
  if (!root) {
    return null
  }
  const coreByLimitId = plainRecord(plainRecord(root.rateLimitsByLimitId)?.codex)
  if (isCoreCodexRateLimitBucket(coreByLimitId)) {
    return coreByLimitId
  }
  const direct = plainRecord(root.rateLimits)
  return isCoreCodexRateLimitBucket(direct) ? direct : null
}

const accountRateLimitsRevisions = new WeakMap<(...args: never[]) => void, string>()

export function tagAccountRateLimitsRevision<T extends (...args: never[]) => void>(
  reporter: T,
  revision: string
): T {
  accountRateLimitsRevisions.set(reporter, revision)
  return reporter
}

export const accountRateLimitsRevision = (reporter: ((...args: never[]) => void) | undefined) =>
  reporter ? accountRateLimitsRevisions.get(reporter) : undefined

export function codexAccountRateLimitNotifications<
  T extends {
    onAccountRateLimits?: ((params: unknown) => void) | undefined
    onNotification?: (method: string, params: unknown) => void
  }
>(
  handlers: T
): Omit<T, 'onNotification'> & { onNotification?: (method: string, params: unknown) => void } {
  const report = handlers.onAccountRateLimits
  if (!report) {
    return handlers
  }
  return {
    ...handlers,
    onNotification(method: string, params: unknown) {
      if (method === CODEX_ACCOUNT_RATE_LIMITS_UPDATED) {
        report(params)
      }
      handlers.onNotification?.(method, params)
    }
  }
}

type MappableCodexRateWindowSnapshot = CodexRateWindowSnapshot & { usedPercent: number }
type CodexRateLimitWindowKind = 'session' | 'weekly' | null

function isMappableCodexRateWindowSnapshot(
  raw: CodexRateWindowSnapshot | null | undefined
): raw is MappableCodexRateWindowSnapshot {
  return typeof raw?.usedPercent === 'number' && Number.isFinite(raw.usedPercent)
}

function classifyWindowDuration(raw: MappableCodexRateWindowSnapshot): CodexRateLimitWindowKind {
  const duration = raw.windowDurationMins
  if (typeof duration !== 'number' || !Number.isFinite(duration)) {
    return null
  }
  if (
    Math.abs(duration - CODEX_SESSION_WINDOW_MINUTES) <= CODEX_WINDOW_DURATION_TOLERANCE_MINUTES
  ) {
    return 'session'
  }
  if (Math.abs(duration - CODEX_WEEKLY_WINDOW_MINUTES) <= CODEX_WINDOW_DURATION_TOLERANCE_MINUTES) {
    return 'weekly'
  }
  return null
}

export function classifyCodexRateLimitWindows(
  result: CodexRateLimitWindowsSnapshot | null | undefined
): {
  session: MappableCodexRateWindowSnapshot | null
  weekly: MappableCodexRateWindowSnapshot | null
} {
  const primary = isMappableCodexRateWindowSnapshot(result?.primary) ? result.primary : null
  const secondary = isMappableCodexRateWindowSnapshot(result?.secondary) ? result.secondary : null
  let session: MappableCodexRateWindowSnapshot | null = null
  let weekly: MappableCodexRateWindowSnapshot | null = null

  for (const window of [primary, secondary]) {
    if (!window) {
      continue
    }
    const kind = classifyWindowDuration(window)
    if (kind === 'session' && !session) {
      session = window
    } else if (kind === 'weekly' && !weekly) {
      weekly = window
    }
  }

  // Unknown durations preserve legacy primary/session and secondary/weekly mapping.
  if (!session && primary && classifyWindowDuration(primary) === null) {
    session = primary
  }
  if (!weekly && secondary && classifyWindowDuration(secondary) === null) {
    weekly = secondary
  }

  return { session, weekly }
}
