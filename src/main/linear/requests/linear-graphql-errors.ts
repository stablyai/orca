import { parseRetryAfterHeaderMs } from '../../../shared/network/retry-after-header'

export type LinearGraphQLError = {
  message: string
  type?: string
  path?: string[]
  extensions?: Record<string, unknown>
}

export type LinearErrorDetails = {
  status?: number
  errors?: LinearGraphQLError[]
  data?: unknown
  raw?: unknown
  cause?: unknown
}

export class LinearError extends Error {
  readonly status?: number
  readonly errors?: LinearGraphQLError[]
  readonly data?: unknown
  readonly raw?: unknown

  constructor(message: string, details: LinearErrorDetails = {}) {
    super(message, details.cause !== undefined ? { cause: details.cause } : undefined)
    this.name = 'LinearError'
    this.status = details.status
    this.errors = details.errors
    this.data = details.data
    this.raw = details.raw
  }
}

// A 2xx response whose body Orca could not read: the request was accepted, so a write may have committed.
export class ResponseUnreadableLinearError extends LinearError {
  constructor(message: string, details: LinearErrorDetails = {}) {
    super(message, details)
    this.name = 'ResponseUnreadableLinearError'
  }
}

type LinearRateLimit = { resetAt?: number; retryAfter?: number }

export class RateLimitedLinearError extends LinearError {
  readonly rateLimit?: LinearRateLimit

  constructor(message: string, details: LinearErrorDetails, headers: Headers) {
    super(message, details)
    this.name = 'RateLimitedLinearError'
    this.rateLimit = linearRateLimit(headers)
  }
}

function linearRateLimit(headers: Headers): LinearRateLimit | undefined {
  const read = (name: string): number | undefined => {
    const value = headers.get(name)
    return value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
      ? Number(value)
      : undefined
  }
  // Linear sends resets for healthy budgets too. Use the latest exhausted window.
  const requests = read('X-RateLimit-Requests-Remaining')
  const endpoint = read('X-RateLimit-Endpoint-Requests-Remaining')
  const complexity = read('X-RateLimit-Complexity-Remaining')
  const cost = read('X-Complexity') ?? 1
  const endpointReset = read('X-RateLimit-Endpoint-Requests-Reset')
  const endpointLimited = endpoint === 0 || (endpoint === undefined && endpointReset !== undefined)
  const complexityLimited = complexity !== undefined && complexity < Math.max(1, cost)
  const requestsReset = read('X-RateLimit-Requests-Reset') ?? 0
  const exhaustedReset = Math.max(
    requests === 0 ? requestsReset : 0,
    endpointLimited ? (endpointReset ?? 0) : 0,
    complexityLimited ? (read('X-RateLimit-Complexity-Reset') ?? 0) : 0
  )
  // Incomplete budget headers can leave the global reset as the only timing hint.
  const resetMs = exhaustedReset || (requests === undefined ? requestsReset : 0)
  const retry = headers.get('Retry-After')
  const retryMs = retry === '0' ? 0 : parseRetryAfterHeaderMs(retry, Number.MAX_SAFE_INTEGER)
  if (!resetMs && retryMs === null) {
    return undefined
  }
  return {
    ...(resetMs ? { resetAt: Math.ceil(resetMs / 1000) } : {}),
    ...(retryMs !== null ? { retryAfter: Math.ceil(retryMs / 1000) } : {})
  }
}

export class AuthenticationLinearError extends LinearError {
  constructor(message: string, details: LinearErrorDetails = {}) {
    super(message, details)
    this.name = 'AuthenticationLinearError'
  }
}

export function parseLinearError(error: unknown): Error {
  if (error instanceof LinearError) {
    return error
  }
  if (error instanceof Error) {
    return error
  }
  return new LinearError(String(error), { raw: error })
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isAuthFailurePayload(status: number, errors?: LinearGraphQLError[]): boolean {
  if (status === 401) {
    return true
  }
  return Boolean(
    errors?.some(
      (entry) =>
        entry.type === 'AuthenticationError' ||
        entry.extensions?.type === 'AuthenticationError' ||
        entry.extensions?.code === 'AUTHENTICATION_ERROR'
    )
  )
}

export function isRateLimitPayload(status: number, errors?: LinearGraphQLError[]): boolean {
  return (
    status === 429 ||
    Boolean(
      errors?.some(
        (entry) =>
          entry.extensions?.code === 'RATELIMITED' || entry.type?.toLowerCase() === 'ratelimited'
      )
    )
  )
}

export function normalizeGraphQLErrors(rawErrors: unknown): LinearGraphQLError[] | undefined {
  if (!Array.isArray(rawErrors) || rawErrors.length === 0) {
    return undefined
  }
  return rawErrors.map((entry) => {
    const record = isRecord(entry) ? entry : {}
    const extensions = isRecord(record.extensions) ? record.extensions : undefined
    const type = typeof extensions?.type === 'string' ? extensions.type : undefined
    const path = Array.isArray(record.path)
      ? record.path.map((segment) => String(segment))
      : undefined
    return {
      message: typeof record.message === 'string' ? record.message : 'Linear GraphQL error',
      ...(type ? { type } : {}),
      ...(path ? { path } : {}),
      ...(extensions ? { extensions } : {})
    }
  })
}
