import type { CodexAppServerConnectionHandlers } from '../../../codex/app-server/codex-app-server-connection-types'

export const CODEX_SESSION_WINDOW_MINUTES = 300
export const CODEX_WEEKLY_WINDOW_MINUTES = 10080
export const CODEX_MONTHLY_WINDOW_MINUTES = 43_200
export const CODEX_ACCOUNT_RATE_LIMITS_UPDATED = 'account/rateLimits/updated'

export function codexAccountRateLimitNotifications(
  handlers: CodexAppServerConnectionHandlers
): CodexAppServerConnectionHandlers {
  const report = handlers.onAccountRateLimits
  if (!report) {
    return handlers
  }
  return {
    ...handlers,
    onNotification(method, params) {
      if (method === CODEX_ACCOUNT_RATE_LIMITS_UPDATED) {
        report(params)
      }
      handlers.onNotification?.(method, params)
    }
  }
}

// Older Codex bucket lengths drift by one minute; tolerate that without absorbing other durations.
const CODEX_WINDOW_DURATION_TOLERANCE_MINUTES = 1

export type CodexRateWindowSnapshot = {
  usedPercent?: unknown
  windowDurationMins?: unknown
  resetsAt?: unknown
}

export type CodexRateLimitWindowsSnapshot = {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readCodexAccountRateLimits(
  payload: unknown
): (Record<string, unknown> & CodexAccountRateLimits) | null {
  const update = isRecord(payload) ? payload.rateLimits : null
  // Model-specific buckets do not describe the account's session or weekly limits.
  return isRecord(update) && (update.limitId == null || update.limitId === 'codex') ? update : null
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
