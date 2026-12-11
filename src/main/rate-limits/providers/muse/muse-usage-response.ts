import type {
  ProviderRateLimits,
  RateLimitWindow,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

// Muse plans meter a five-hour session window and a weekly allowance.
const SESSION_WINDOW_MINUTES = 300
const WEEKLY_WINDOW_MINUTES = 10_080

export type MuseUsageReading =
  | { kind: 'ok'; limits: ProviderRateLimits; accountHint?: string | null }
  | {
      kind: 'no-allowance'
      failureKind: UsageRateLimitFailureKind
      message: string
      reason: string | null
      accountHint: string | null
    }

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTimestampMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function parseWindow(
  value: unknown,
  defaultWindowMinutes: number
): RateLimitWindow | null | undefined {
  if (value == null) {
    return null
  }
  if (
    !isRecord(value) ||
    !isFiniteNumber(value.usedPercent) ||
    value.usedPercent < 0 ||
    (value.resetsAtMs != null && !isTimestampMs(value.resetsAtMs))
  ) {
    return undefined
  }
  const windowMinutes =
    isFiniteNumber(value.windowDurationMins) && value.windowDurationMins > 0
      ? value.windowDurationMins
      : defaultWindowMinutes
  return {
    // Muse reports over-quota usage above 100; meters share the 0-100 contract.
    usedPercent: Math.min(100, Math.max(0, value.usedPercent)),
    windowMinutes,
    resetsAt: isTimestampMs(value.resetsAtMs) ? value.resetsAtMs : null,
    resetDescription: null
  }
}

export function extractAccountHint(
  payload: Record<string, unknown>,
  allowance?: Record<string, unknown>
): string | null {
  for (const source of [payload, allowance]) {
    if (!source) {
      continue
    }
    for (const key of ['accountId', 'userId', 'email', 'subject']) {
      const value = source[key]
      if (typeof value === 'string' && value.trim()) {
        const normalized = value.trim()
        return `${key}:${key === 'email' ? normalized.toLowerCase() : normalized}`
      }
    }
  }
  return null
}

function describeMissingAllowance(reason: unknown): {
  failureKind: UsageRateLimitFailureKind
  message: string
  reason: string | null
} {
  const normalizedReason = typeof reason === 'string' && reason.trim() ? reason.trim() : null
  // Reason codes from Muse 1.4.14: api_key, no_allowance, server_sent_no_usage.
  if (normalizedReason === 'api_key') {
    return {
      failureKind: 'no-subscription',
      message: 'Muse usage is unavailable. Muse is signed in with an API key, not a subscription.',
      reason: normalizedReason
    }
  }
  if (normalizedReason === 'no_allowance') {
    return {
      failureKind: 'no-subscription',
      message: 'Muse usage is unavailable. This account has no Muse subscription allowance.',
      reason: normalizedReason
    }
  }
  return {
    failureKind: 'usage-unavailable',
    message: 'Muse usage is unavailable. Muse did not report a subscription allowance.',
    reason: normalizedReason
  }
}

/** Parses `muse usage --json` (schemaVersion 1); returns null for anything that is not that shape. */
export function parseMuseUsageStdout(stdout: string, now: number): MuseUsageReading | null {
  let payload: unknown
  try {
    payload = JSON.parse(stdout.trim())
  } catch {
    return null
  }
  if (!isRecord(payload) || payload.schemaVersion !== 1 || !('allowance' in payload)) {
    return null
  }
  const allowance = payload.allowance
  if (allowance === null) {
    return {
      kind: 'no-allowance',
      ...describeMissingAllowance(payload.reason),
      accountHint: extractAccountHint(payload)
    }
  }
  if (!isRecord(allowance)) {
    return null
  }
  const session = parseWindow(allowance.window, SESSION_WINDOW_MINUTES)
  const weekly = parseWindow(allowance.weekly, WEEKLY_WINDOW_MINUTES)
  if (session === undefined || weekly === undefined) {
    return null
  }
  if (!session && !weekly) {
    return {
      kind: 'no-allowance',
      ...describeMissingAllowance(payload.reason),
      accountHint: extractAccountHint(payload, allowance)
    }
  }
  const observedAtMs = isTimestampMs(allowance.asOfMs) ? allowance.asOfMs : undefined
  return {
    kind: 'ok',
    accountHint: extractAccountHint(payload, allowance),
    limits: {
      provider: 'muse',
      session,
      weekly,
      // Fetch time drives refresh cadence; a cached older asOfMs is kept separately in usageMetadata.
      updatedAt: now,
      planType: typeof allowance.tier === 'string' && allowance.tier ? allowance.tier : null,
      error: null,
      status: 'ok',
      usageMetadata: {
        source: 'cli',
        attemptedSources: ['cli'],
        probeMode: 'passive',
        ...(observedAtMs !== undefined ? { observedAtMs } : {})
      }
    }
  }
}

/** Parses MSP `usage/changed` or `usage/read` payloads returned by `muse serve`. */
export function parseMuseServeUsage(value: unknown, now: number): ProviderRateLimits | null {
  if (!isRecord(value)) {
    return null
  }
  const session = parseWindow(value.window, SESSION_WINDOW_MINUTES)
  const weekly = parseWindow(value.weekly, WEEKLY_WINDOW_MINUTES)
  if (session === undefined || weekly === undefined || (!session && !weekly)) {
    return null
  }
  const observedAtMs = isTimestampMs(value.observedAtMs)
    ? value.observedAtMs
    : isTimestampMs(value.asOfMs)
      ? value.asOfMs
      : null
  if (observedAtMs === null) {
    return null
  }
  return {
    provider: 'muse',
    session,
    weekly,
    updatedAt: now,
    planType: typeof value.tier === 'string' && value.tier ? value.tier : null,
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      probeMode: 'active-probe',
      observedAtMs
    }
  }
}

export function newestMuseUsage(
  previous: ProviderRateLimits | null,
  next: ProviderRateLimits | null
): ProviderRateLimits | null {
  if (!next) {
    return previous
  }
  if (!previous) {
    return next
  }
  return (next.usageMetadata?.observedAtMs ?? 0) > (previous.usageMetadata?.observedAtMs ?? 0)
    ? next
    : previous
}
