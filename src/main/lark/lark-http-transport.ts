// Authenticated fetch transport for Feishu/Lark Open APIs: token cache, 429 backoff, and error ring.
import { larkEndpoints, type LarkRegion } from '../../shared/connector-bot-lark-contract'
import { readFetchResponseTextWithinLimit } from '../../shared/network/fetch-response-body'
import {
  asLarkNumber,
  asLarkString,
  type LarkRawRecord,
  parseResetSeconds,
  tryParseRecord,
  readLarkResource
} from './lark-http-response'
import { mainSessionFetch } from '../network/main-session-fetch'

const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_RATE_LIMIT_RETRIES = 3
const MAX_RECORDED_ERRORS = 20
const TOKEN_REFRESH_LEAD_MS = 300_000

const TOKEN_EXPIRED_CODES = new Set([99991661, 99991663, 99991664])
const RATE_LIMIT_CODE = 99991400
const MAX_RATE_LIMIT_WAIT_SEC = 30
const AUTH_ERROR_CODES = new Set([10003, 10014, 20001, 99991660, 99991665])
const PERMISSION_PENDING_CODES = new Set([99991672, 99991679, 99991668, 230027, 10012])

export type LarkRequestGuard = { signal: AbortSignal; authorized: () => boolean }
export { asLarkNumber, asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-response'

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

const isLarkRateLimitError = (error: LarkApiError): boolean =>
  error.httpStatus === 429 || error.code === RATE_LIMIT_CODE

/** Network failures, timeouts, 5xx and rate limits; other API refusals won't improve on retry. */
export const isLarkTransientError = (error: unknown): boolean =>
  !(error instanceof LarkApiError) ||
  error.httpStatus >= 500 ||
  error.httpStatus === 408 ||
  isLarkRateLimitError(error)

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

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.()
  })

export type LarkRestClientOptions = {
  appId: string
  appSecret: string
  region: LarkRegion
  baseUrl?: string
  fetchImpl?: typeof fetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  maxRateLimitRetries?: number
  timeoutMs?: number
}

export class LarkHttpTransport {
  readonly appId: string
  readonly region: LarkRegion
  readonly baseUrl: string
  private readonly appSecret: string
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly maxRateLimitRetries: number
  private readonly timeoutMs?: number
  private tokenCache: { token: string; refreshAt: number } | null = null
  private inflightToken: Promise<string> | null = null
  private readonly errorRing: LarkApiErrorRecord[] = []

  constructor(options: LarkRestClientOptions) {
    this.appId = options.appId
    this.appSecret = options.appSecret
    this.region = options.region
    this.baseUrl = (options.baseUrl ?? larkEndpoints(options.region).openApiBaseUrl).replace(
      /\/+$/,
      ''
    )
    this.fetchImpl = options.fetchImpl ?? mainSessionFetch
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? defaultSleep
    this.maxRateLimitRetries = options.maxRateLimitRetries ?? DEFAULT_MAX_RATE_LIMIT_RETRIES
    this.timeoutMs = options.timeoutMs
  }

  lastErrors(): LarkApiErrorRecord[] {
    return [...this.errorRing]
  }

  async getTenantAccessToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.tokenCache && this.now() < this.tokenCache.refreshAt) {
      return this.tokenCache.token
    }
    if (this.inflightToken) {
      return this.inflightToken
    }
    const pending = this.fetchTenantAccessToken()
    this.inflightToken = pending
    try {
      return await pending
    } finally {
      if (this.inflightToken === pending) {
        this.inflightToken = null
      }
    }
  }

  authedJson(
    method: string,
    path: string,
    body?: unknown,
    guard?: LarkRequestGuard
  ): Promise<LarkRawRecord> {
    return this.executeWithAuthRetry(async (token) => {
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json; charset=utf-8'
      }
      const init = {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      }
      return this.request(
        path,
        init,
        (response) => this.readJsonResponse(path, response, guard),
        guard
      )
    }, guard)
  }

  authedMultipart(path: string, form: FormData): Promise<LarkRawRecord> {
    return this.executeWithAuthRetry(async (token) => {
      const init = { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form }
      return this.request(path, init, (response) => this.readJsonResponse(path, response))
    })
  }

  authedBinary(
    path: string,
    guard?: LarkRequestGuard
  ): Promise<{ bytes: Buffer; contentType?: string }> {
    return this.executeWithAuthRetry(async (token) => {
      return this.request(
        path,
        { method: 'GET', headers: { Authorization: `Bearer ${token}` }, redirect: 'error' },
        async (response) => {
          const result = await readLarkResource(response)
          if (!result.bytes) {
            throw this.recordError(
              path,
              response.status,
              result.error,
              parseResetSeconds(response.headers)
            )
          }
          return result
        },
        guard,
        30_000
      )
    }, guard)
  }

  private async fetchTenantAccessToken(): Promise<string> {
    const path = '/open-apis/auth/v3/tenant_access_token/internal'
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: this.appId, app_secret: this.appSecret })
    }
    const body = await this.request(path, init, (response) => this.readJsonResponse(path, response))
    const token = asLarkString(body.tenant_access_token)
    if (!token) {
      throw this.recordError(path, 200, body)
    }
    const ttlMs = Math.max(1_000, (asLarkNumber(body.expire) ?? 7200) * 1_000)
    const leadMs = Math.min(TOKEN_REFRESH_LEAD_MS, Math.floor(ttlMs * 0.2))
    this.tokenCache = { token, refreshAt: this.now() + ttlMs - leadMs }
    return token
  }

  private async executeWithAuthRetry<T>(
    work: (token: string) => Promise<T>,
    guard?: LarkRequestGuard
  ): Promise<T> {
    let tokenRefreshed = false
    for (let rateAttempt = 0; ; rateAttempt += 1) {
      try {
        guard?.signal.throwIfAborted()
        if (guard && !guard.authorized()) {
          throw new Error('No longer authorized')
        }
        return await work(await this.getTenantAccessToken())
      } catch (error) {
        if (!tokenRefreshed && isLarkTokenExpiredError(error)) {
          this.tokenCache = null
          tokenRefreshed = true
          rateAttempt -= 1
          continue
        }
        if (
          error instanceof LarkApiError &&
          isLarkRateLimitError(error) &&
          rateAttempt < this.maxRateLimitRetries
        ) {
          // A server-sent reset is capped too: a large one would park the send and its caller.
          const waitSec = Math.min(MAX_RATE_LIMIT_WAIT_SEC, error.retryAfterSec ?? 2 ** rateAttempt)
          await this.sleep(Math.max(10, waitSec * 1_000))
          continue
        }
        throw error
      }
    }
  }

  private async readJsonResponse(
    path: string,
    response: Response,
    guard?: LarkRequestGuard
  ): Promise<LarkRawRecord> {
    const parsed = tryParseRecord(
      guard ? await readFetchResponseTextWithinLimit(response, 1024 * 1024) : await response.text()
    )
    const code = asLarkNumber(parsed?.code) ?? null
    if (!response.ok || (code !== null && code !== 0)) {
      throw this.recordError(path, response.status, parsed, parseResetSeconds(response.headers))
    }
    return parsed ?? {}
  }

  private recordError(
    path: string,
    httpStatus: number,
    parsed: LarkRawRecord | null,
    retryAfterSec: number | null = null
  ): LarkApiError {
    const code = asLarkNumber(parsed?.code) ?? null
    const cleanPath = path.split('?')[0] ?? path
    this.errorRing.push({ at: this.now(), path: cleanPath, httpStatus, code })
    if (this.errorRing.length > MAX_RECORDED_ERRORS) {
      this.errorRing.shift()
    }
    return new LarkApiError({
      httpStatus,
      code,
      apiMessage: asLarkString(parsed?.msg) ?? `HTTP ${httpStatus}`,
      path: cleanPath,
      retryAfterSec
    })
  }

  /** The timeout covers the body read too: a stalled body would otherwise never end. */
  private async request<T>(
    path: string,
    init: RequestInit,
    read: (response: Response) => Promise<T>,
    guard?: LarkRequestGuard,
    timeout = DEFAULT_TIMEOUT_MS
  ): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs ?? timeout)
    timer.unref?.()
    try {
      const signal = guard ? AbortSignal.any([controller.signal, guard.signal]) : controller.signal
      signal.throwIfAborted()
      if (guard && !guard.authorized()) {
        throw new Error('No longer authorized')
      }
      const request = guard ? { ...init, signal, redirect: 'error' as const } : { ...init, signal }
      return await read(await this.fetchImpl(`${this.baseUrl}${path}`, request))
    } finally {
      clearTimeout(timer)
    }
  }
}
