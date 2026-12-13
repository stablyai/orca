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
