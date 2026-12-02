import type { LinearError } from '@linear/sdk'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { parseRetryAfterHeaderMs } from '../../../shared/network/retry-after-header'

const FALLBACK_BLOCK_MS = 60_000
// Provider quotas reset hourly. Leave room for clock skew without allowing indefinite holds.
const MAX_COOLDOWN_MS = 2 * 60 * 60_000
const blockedUntil = new BoundedMap<string, number>({ maxEntries: 128 })

export class LinearRateLimitError extends Error {
  constructor(
    readonly retryAt: number,
    readonly mutationMayHaveCommitted = false
  ) {
    const formatted = new Date(Math.ceil(retryAt / 60_000) * 60_000).toISOString()
    const minute = formatted.slice(formatted.indexOf('T') + 1, formatted.indexOf('T') + 6)
    super(`Linear rate limit, retry after ${minute} UTC`)
    this.name = 'LinearRateLimitError'
  }
}

export function findLinearRateLimitError(error: unknown): LinearRateLimitError | undefined {
  if (error instanceof LinearRateLimitError) {
    return error
  }
  // SDK model calls wrap errors from the GraphQL client in a LinearError.
  if (error instanceof Error && 'raw' in error && error.raw instanceof LinearRateLimitError) {
    return error.raw
  }
  return undefined
}

function activeReset(scope: string, now: number): number {
  const retryAt = blockedUntil.get(scope)
  if (retryAt !== undefined && retryAt <= now) {
    blockedUntil.delete(scope)
  }
  return retryAt ?? 0
}

export function checkLinearRateLimit(scope: string, accountScope?: string): void {
  const now = Date.now()
  const retryAt = Math.max(
    activeReset(scope, now),
    accountScope ? activeReset(accountScope, now) : 0
  )
  if (retryAt > now) {
    throw new LinearRateLimitError(retryAt)
  }
}

const RESET_BUCKETS = ['requests', 'complexity', 'endpoint-requests']

export function recordLinearRateLimit(
  scope: string,
  error: LinearError,
  accountScope?: string
): LinearRateLimitError | null {
  const response = error.raw?.response
  const rateLimited =
    error.status === 429 ||
    error.type === 'Ratelimited' ||
    /\brate limit exceeded\b/i.test(error.message) ||
    response?.errors?.some(
      ({ extensions }) => extensions && 'code' in extensions && extensions.code === 'RATELIMITED'
    )
  if (!rateLimited) {
    return null
  }

  const now = Date.now()
  const headers = response?.headers
  const retryAfter = parseRetryAfterHeaderMs(headers?.get('retry-after'), MAX_COOLDOWN_MS, now)
  const resets = RESET_BUCKETS.flatMap((bucket) => {
    const remaining = headers?.get(`x-ratelimit-${bucket}-remaining`)
    const reset = Number(headers?.get(`x-ratelimit-${bucket}-reset`))
    return (remaining == null || remaining === '0') && Number.isSafeInteger(reset) && reset > now
      ? [Math.min(reset, now + MAX_COOLDOWN_MS)]
      : []
  })
  const retryAt = Math.max(
    blockedUntil.peek(scope) ?? 0,
    accountScope ? (blockedUntil.peek(accountScope) ?? 0) : 0,
    retryAfter !== null
      ? now + retryAfter
      : resets.length > 0
        ? Math.max(...resets)
        : now + FALLBACK_BLOCK_MS
  )
  blockedUntil.set(scope, retryAt)
  if (accountScope) {
    blockedUntil.set(accountScope, retryAt)
  }
  // Preserve the write outcome signal without retaining an SDK error that can contain request data.
  const mutationMayHaveCommitted =
    error.errors?.some(({ path }) => path && path.length > 1) ||
    Object.values(error.data ?? {}).some(
      (payload: unknown) =>
        payload !== null &&
        typeof payload === 'object' &&
        'success' in payload &&
        payload.success === true
    )
  return new LinearRateLimitError(retryAt, mutationMayHaveCommitted)
}
