// Pure JSON/binary response parsing, error classification, and deadline helpers for Feishu/Lark transport.
import {
  readFetchResponseBytesWithinLimit,
  readFetchResponseTextWithinLimit
} from '../../shared/network/fetch-response-body'
import { isLarkQuotaExceededError } from './lark-quota-pause'

const ERROR_BODY_LIMIT = 64 * 1024
const TOKEN_EXPIRED_CODES = new Set([99991661, 99991663, 99991664])
const RATE_LIMIT_CODE = 99991400
const AUTH_ERROR_CODES = new Set([10003, 10014, 20001, 99991660, 99991665])
const PERMISSION_PENDING_CODES = new Set([99991672, 99991679, 99991668, 230027, 10012])

export type LarkRawRecord = Record<string, unknown>

export type LarkApiErrorRecord = {
  at: number
  path: string
  httpStatus: number
  code: number | null
}

export class LarkApiError extends Error {
  readonly httpStatus: number
  readonly code: number | null
  readonly apiMessage: string
  readonly path: string
  readonly retryAfterSec: number | null

  constructor(options: {
    httpStatus: number
    code: number | null
    apiMessage: string
    path: string
    retryAfterSec?: number | null
  }) {
    super(
      `Lark API error on ${options.path} (HTTP ${options.httpStatus}, code ${options.code ?? 'none'}): ${options.apiMessage}`
    )
    this.name = 'LarkApiError'
    this.httpStatus = options.httpStatus
    this.code = options.code
    this.apiMessage = options.apiMessage
    this.path = options.path
    this.retryAfterSec = options.retryAfterSec ?? null
  }
}

export const isLarkTokenExpiredError = (error: unknown): boolean =>
  error instanceof LarkApiError && error.code !== null && TOKEN_EXPIRED_CODES.has(error.code)

export const isLarkRateLimitError = (error: LarkApiError): boolean =>
  !isLarkQuotaExceededError(error) && (error.httpStatus === 429 || error.code === RATE_LIMIT_CODE)

/** Network failures, timeouts, 5xx, rate limits, and quota exhaustion; other API refusals won't improve on retry. */
export const isLarkTransientError = (error: unknown): boolean =>
  !(error instanceof LarkApiError) ||
  error.httpStatus >= 500 ||
  error.httpStatus === 408 ||
  isLarkRateLimitError(error) ||
  isLarkQuotaExceededError(error)

export const isLarkAuthErrorCode = (code: number): boolean => AUTH_ERROR_CODES.has(code)

export const isLarkAuthError = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  (error.httpStatus === 401 || (error.code !== null && isLarkAuthErrorCode(error.code)))

export function isLarkPermissionPendingError(error: unknown): boolean {
  if (!(error instanceof LarkApiError)) {
    return false
  }
  if (error.code !== null && PERMISSION_PENDING_CODES.has(error.code)) {
    return true
  }
  const msg = error.apiMessage.toLowerCase()
  return msg.includes('im:message.group_msg') || msg.includes('approval') || msg.includes('scope')
}

export const larkAbortError = (signal?: AbortSignal): unknown =>
  signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError')

export const larkTimeoutError = (): Error =>
  new DOMException('The operation was aborted due to timeout.', 'AbortError')

export function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    promise.catch(() => undefined)
    return Promise.reject(larkAbortError(signal))
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(larkAbortError(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

export type LarkDeadlineScope = {
  signal?: AbortSignal
  deadlineAt?: number
  check: (now: () => number) => number | undefined
  dispose: () => void
}

export function createLarkDeadlineScope(
  now: () => number,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): LarkDeadlineScope {
  const deadlineMs = options?.timeoutMs
  let deadlineAt: number | undefined
  let deadlineController: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  if (deadlineMs !== undefined) {
    deadlineAt = now() + deadlineMs
    deadlineController = new AbortController()
    if (deadlineMs <= 0) {
      deadlineController.abort(larkTimeoutError())
    } else {
      timer = setTimeout(() => deadlineController!.abort(), deadlineMs)
      timer.unref?.()
    }
  }
  const signal =
    options?.signal && deadlineController
      ? AbortSignal.any([options.signal, deadlineController.signal])
      : (options?.signal ?? deadlineController?.signal)
  return {
    signal,
    deadlineAt,
    check(clock) {
      if (signal?.aborted) {
        throw larkAbortError(signal)
      }
      if (deadlineAt === undefined) {
        return undefined
      }
      const remaining = deadlineAt - clock()
      if (remaining <= 0) {
        throw larkTimeoutError()
      }
      return remaining
    },
    dispose() {
      clearTimeout(timer)
    }
  }
}

export class LarkAppAbortMap {
  private readonly controllers = new Map<string, AbortController>()

  signalFor(appId: string): AbortSignal {
    const existing = this.controllers.get(appId)
    if (existing) {
      return existing.signal
    }
    const created = new AbortController()
    this.controllers.set(appId, created)
    return created.signal
  }

  abort(appId: string): void {
    this.controllers.get(appId)?.abort()
    this.controllers.delete(appId)
  }

  abortAll(): void {
    this.controllers.forEach((c) => c.abort())
    this.controllers.clear()
  }
}

export function asLarkRecord(value: unknown): LarkRawRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed to non-null plain object above.
      (value as LarkRawRecord)
    : null
}

export const asLarkString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

export const asLarkNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

export function parseResetSeconds(headers: Headers): number | null {
  const raw = headers.get('x-ogw-ratelimit-reset') ?? headers.get('retry-after')
  const parsed = raw ? Number(raw) : Number.NaN
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

export function tryParseRecord(text: string): LarkRawRecord | null {
  try {
    return asLarkRecord(JSON.parse(text))
  } catch {
    return null
  }
}

export async function readLarkBinaryResponse(
  response: Response,
  maxBytes: number
): Promise<
  { ok: true; bytes: Buffer; contentType?: string } | { ok: false; error: LarkRawRecord | null }
> {
  if (!response.ok) {
    const body = await readFetchResponseTextWithinLimit(response, ERROR_BODY_LIMIT).catch(() => '')
    return { ok: false, error: tryParseRecord(body) }
  }
  const contentType = response.headers.get('content-type') ?? undefined
  const data = await readFetchResponseBytesWithinLimit(response, maxBytes)
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  // Lark's resource endpoint can return HTTP 200 with a JSON error envelope instead of bytes.
  if (
    contentType?.includes('application/json') &&
    !response.headers.has('content-disposition') &&
    bytes.length <= ERROR_BODY_LIMIT
  ) {
    const parsed = tryParseRecord(bytes.toString('utf-8'))
    if (asLarkNumber(parsed?.code) && asLarkString(parsed?.msg)) {
      return { ok: false, error: parsed }
    }
  }
  return { ok: true, bytes, contentType }
}
