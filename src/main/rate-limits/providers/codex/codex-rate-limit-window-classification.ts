export const CODEX_SESSION_WINDOW_MINUTES = 300
export const CODEX_WEEKLY_WINDOW_MINUTES = 10080
export const CODEX_MONTHLY_WINDOW_MINUTES = 43_200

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

type MappableCodexRateWindowSnapshot = CodexRateWindowSnapshot & { usedPercent: number }
type CodexRateLimitWindowKind = 'session' | 'weekly' | null

function isMappableCodexRateWindowSnapshot(
  raw: CodexRateWindowSnapshot | null | undefined
): raw is MappableCodexRateWindowSnapshot {
  return typeof raw?.usedPercent === 'number' && Number.isFinite(raw.usedPercent)
}

function classifyDurationMinutes(duration: unknown): CodexRateLimitWindowKind {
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

/** Reported window length with 5h/7d drift snapped; Free/Go plans report a single 30-day window. */
export function resolveCodexWindowMinutes(duration: unknown, fallbackMinutes: number): number {
  const kind = classifyDurationMinutes(duration)
  if (kind === 'session') {
    return CODEX_SESSION_WINDOW_MINUTES
  }
  if (kind === 'weekly') {
    return CODEX_WEEKLY_WINDOW_MINUTES
  }
  // Phones reject a whole account snapshot whose window is longer than this.
  return typeof duration === 'number' && duration > 0 && duration <= Number.MAX_SAFE_INTEGER
    ? duration
    : fallbackMinutes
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
    const kind = classifyDurationMinutes(window.windowDurationMins)
    if (kind === 'session' && !session) {
      session = window
    } else if (kind === 'weekly' && !weekly) {
      weekly = window
    }
  }

  // Unknown durations preserve legacy primary/session and secondary/weekly mapping.
  if (!session && primary && classifyDurationMinutes(primary.windowDurationMins) === null) {
    session = primary
  }
  if (!weekly && secondary && classifyDurationMinutes(secondary.windowDurationMins) === null) {
    weekly = secondary
  }

  return { session, weekly }
}
