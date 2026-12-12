import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { mapClaudeUsageWindow, parseClaudeUsageResetTimestamp } from './claude-usage-window'

const FIVE_HOUR_WINDOW_MINUTES = 300
const SEVEN_DAY_WINDOW_MINUTES = 10_080

type SeatQuotaEntry = {
  session: RateLimitWindow | null
  weekly: RateLimitWindow | null
  fableWeekly: RateLimitWindow | null
  planType: string | null
  healthy: boolean
  hasPrimary: boolean
  primaryMaxUsed: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function trimmedString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function finitePositive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function roundTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100
}

function isOfficialAnthropicHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.+$/u, '')
  return normalized === 'anthropic.com' || normalized.endsWith('.anthropic.com')
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/\.+$/u, '')
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) {
    return true
  }
  if (normalized === '::1' || normalized === '[::1]') {
    return true
  }
  const match = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(normalized)
  return (
    match !== null && Number(match[1]) <= 255 && Number(match[2]) <= 255 && Number(match[3]) <= 255
  )
}

/**
 * Parses a non-official Anthropic-compatible base URL.
 * Requires HTTPS outside loopback so bearer credentials are never sent in plaintext,
 * and rejects official Anthropic hosts.
 */
export function parseCustomEndpointBaseUrl(baseUrl: string): URL | null {
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    return null
  }
  if (!url.hostname || isOfficialAnthropicHost(url.hostname)) {
    return null
  }
  if (url.protocol === 'https:') {
    return url
  }
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) {
    return url
  }
  return null
}

function resolveMountPrefix(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/u, '')
  if (!trimmed || trimmed === '/v1') {
    return ''
  }
  return trimmed.endsWith('/v1') ? trimmed.slice(0, -3) : trimmed
}

/**
 * Builds a quota endpoint URL inside the configured relay mount prefix (preserving any
 * multi-tenant path prefix while stripping an optional trailing `/v1`, credentials, query, and hash).
 */
export function buildCustomEndpointQuotaUrl(baseUrl: string, pathname: string): string | null {
  const url = parseCustomEndpointBaseUrl(baseUrl)
  if (!url) {
    return null
  }
  const mountPrefix = resolveMountPrefix(url.pathname)
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`
  url.username = ''
  url.password = ''
  url.pathname = `${mountPrefix}${normalizedPath}`
  url.search = ''
  url.hash = ''
  return url.toString()
}

function computeUsedPercent(used: number, limit: number): number {
  if (used >= limit) {
    return 100
  }
  const rounded = Math.round((used / limit) * 10_000) / 100
  // Keep strictly unspent quota below 100 so spentLimitWindowsUntil does not treat headroom as exhausted.
  return rounded >= 100 ? 99.99 : Math.max(0, rounded)
}

function parseSeatRatioWindow(value: unknown, windowMinutes: number): RateLimitWindow | null {
  const raw = asRecord(value)
  const ratio = finiteNonNegative(raw.used)
  if (ratio === null || ratio > 1) {
    return null
  }
  const resetAt =
    typeof raw.reset_at === 'string' || typeof raw.reset_at === 'number' ? raw.reset_at : undefined
  return mapClaudeUsageWindow(
    { used_percentage: computeUsedPercent(ratio, 1), resets_at: resetAt },
    windowMinutes
  )
}

function selectRepresentativeSeat(seats: readonly SeatQuotaEntry[]): SeatQuotaEntry | null {
  if (seats.length === 0) {
    return null
  }
  const healthySeats = seats.filter((seat) => seat.healthy)
  const pool = healthySeats.length > 0 ? healthySeats : seats
  const withPrimary = pool.filter((seat) => seat.hasPrimary)
  const candidates = withPrimary.length > 0 ? withPrimary : pool
  // Multi-seat pools route across available seats, so the lowest peak utilization reflects usable headroom.
  return candidates.reduce((best, seat) =>
    seat.primaryMaxUsed < best.primaryMaxUsed ? seat : best
  )
}

/**
 * Parses `GET /quota-api/seats` (`object: "key_seats"`) into Orca's Claude rate-limit structure.
 * Evaluates every eligible seat in the already size-bounded response rather than truncating early.
 */
export function parseCustomEndpointSeatQuota(
  payload: unknown,
  now: number = Date.now()
): ProviderRateLimits | null {
  const data = asRecord(payload)
  if (data.object !== 'key_seats' || !Array.isArray(data.seats)) {
    return null
  }

  const parsedSeats: SeatQuotaEntry[] = []
  for (const entry of data.seats) {
    const seat = asRecord(entry)
    const session = parseSeatRatioWindow(seat.w5h, FIVE_HOUR_WINDOW_MINUTES)
    const weekly = parseSeatRatioWindow(seat.w7d, SEVEN_DAY_WINDOW_MINUTES)
    const fableWeekly = parseSeatRatioWindow(seat.fable7d, SEVEN_DAY_WINDOW_MINUTES)
    if (!session && !weekly && !fableWeekly) {
      continue
    }
    const stateCode = trimmedString(asRecord(seat.state).code)?.toLowerCase()
    const healthy = !stateCode || stateCode === 'ok'
    const primaryValues = [session?.usedPercent, weekly?.usedPercent].filter(
      (pct): pct is number => pct !== undefined
    )
    const primaryMaxUsed =
      primaryValues.length > 0 ? Math.max(...primaryValues) : (fableWeekly?.usedPercent ?? 100)
    const tier = trimmedString(seat.tier)
    parsedSeats.push({
      session,
      weekly,
      fableWeekly,
      planType: tier ? tier.slice(0, 128) : null,
      healthy,
      hasPrimary: primaryValues.length > 0,
      primaryMaxUsed
    })
  }

  const selected = selectRepresentativeSeat(parsedSeats)
  if (!selected) {
    return null
  }

  return {
    provider: 'claude',
    session: selected.session,
    weekly: selected.weekly,
    fableWeekly: selected.fableWeekly,
    ...(selected.planType ? { planType: selected.planType } : {}),
    updatedAt: now,
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'web',
      attemptedSources: ['web']
    }
  }
}

function parseCappedUsdWindow(value: unknown, windowMinutes: number): RateLimitWindow | null {
  const raw = asRecord(value)
  const limit = finitePositive(raw.limit)
  const used = finiteNonNegative(raw.used)
  if (limit === null || used === null) {
    return null
  }
  const resetAt =
    typeof raw.reset_at === 'string' || typeof raw.reset_at === 'number' ? raw.reset_at : undefined
  const resetsAt = parseClaudeUsageResetTimestamp(resetAt)
  // Compute utilization from unrounded amounts and keep unspent headroom below the 100% spent cutoff.
  return mapClaudeUsageWindow(
    {
      used_percentage: computeUsedPercent(used, limit),
      resets_at: resetsAt ?? undefined
    },
    windowMinutes
  )
}

/**
 * Parses `GET /v1/me/quota` (`object: "api_key_quota"`) when a custom endpoint enforces USD window
 * caps or a total USD balance limit. Unlimited keys (every limit null) return null.
 */
export function parseCustomEndpointKeyQuota(
  payload: unknown,
  now: number = Date.now()
): ProviderRateLimits | null {
  const data = asRecord(payload)
  if (data.object !== 'api_key_quota') {
    return null
  }
  const key = asRecord(data.key)
  if (key.expired === true) {
    return null
  }
  if (typeof key.status === 'string' && key.status !== 'active') {
    return null
  }

  const windowsMap = asRecord(data.windows)
  const session = parseCappedUsdWindow(windowsMap['5h'], FIVE_HOUR_WINDOW_MINUTES)
  const weekly = parseCappedUsdWindow(windowsMap['7d'], SEVEN_DAY_WINDOW_MINUTES)

  const usd = asRecord(data.usd)
  const limit = finitePositive(usd.limit)
  const used = finiteNonNegative(usd.used)
  const remaining =
    limit !== null
      ? (finiteNonNegative(usd.remaining) ?? (used !== null ? Math.max(0, limit - used) : null))
      : null
  const prepaidBalance =
    remaining !== null
      ? {
          // Check availability on unrounded remaining balance so sub-cent positive credit stays available.
          available: remaining > 0,
          entries: [
            {
              currencyCode: 'USD',
              total: roundTwoDecimals(remaining),
              granted: 0,
              toppedUp: 0
            }
          ]
        }
      : null

  const makeResult = (
    fields: Pick<ProviderRateLimits, 'session' | 'weekly' | 'prepaidBalance'>
  ): ProviderRateLimits => ({
    provider: 'claude',
    ...fields,
    updatedAt: now,
    error: null,
    status: 'ok',
    usageMetadata: { source: 'web', attemptedSources: ['web'] }
  })

  // An exhausted hard total USD cap blocks turns even when 5h/7d windows still have headroom.
  if (prepaidBalance && !prepaidBalance.available) {
    return makeResult({ session: null, weekly: null, prepaidBalance })
  }
  if (session || weekly) {
    // Do not publish a total USD cap as `extraUsage`: relays still enforce hard 5h/7d window caps,
    // whereas `extraUsage` tells Orca overage credits carry turns past a spent window.
    return makeResult({ session, weekly, ...(prepaidBalance ? { prepaidBalance } : {}) })
  }
  return prepaidBalance ? makeResult({ session: null, weekly: null, prepaidBalance }) : null
}
