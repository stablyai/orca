// Authenticated fetch transport for Feishu/Lark Open APIs: token cache, 429 backoff, and error ring.
import {
  larkAppKey,
  larkAppOfKey,
  larkEndpoints,
  type LarkRegion
} from '#shared/connector-bot-lark-contract'
import type { MainHttpFetchInit } from '../network/http-client'
import { mainSessionFetch } from '../network/main-session-fetch'
import {
  asLarkNumber,
  asLarkString,
  parseResetSeconds,
  readLarkBinaryResponse,
  tryParseRecord,
  type LarkRawRecord
} from './lark-http-response'

import { resolveLarkEndpoints } from './lark-endpoint-overrides'
import { isLarkQuotaExceededError, LarkQuotaPause } from './lark-quota-pause'

export { asLarkNumber, asLarkRecord, asLarkString, type LarkRawRecord } from './lark-http-response'
export { isLarkQuotaExceededError } from './lark-quota-pause'

const DEFAULT_TIMEOUT_MS = 15_000
const BINARY_TIMEOUT_MS = 30_000
const UPLOAD_TIMEOUT_MS = 120_000
const DEFAULT_MAX_RATE_LIMIT_RETRIES = 3
const MAX_RECORDED_ERRORS = 20
const TOKEN_REFRESH_LEAD_MS = 300_000

const TOKEN_EXPIRED_CODES = new Set([99991661, 99991663, 99991664])
const RATE_LIMIT_CODE = 99991400
export const MAX_RATE_LIMIT_WAIT_SEC = 30
// Refusals that pass on their own: 230020 frequency limit; 230049 message is still being sent.
const PASSING_SEND_CODES = new Set([230020, 230049])
const AUTH_ERROR_CODES = new Set([10003, 10014, 20001, 99991660, 99991665])
const PERMISSION_PENDING_CODES = new Set([99991672, 99991679, 99991668, 230027, 10012])

export type LarkApiErrorRecord = {
  at: number
  path: string
  httpStatus: number
  code: number | null
}

export class LarkApiError extends Error {
  readonly httpStatus: number
  readonly code: number | null
  /** Lark's own words, `HTTP <status>` without them, and empty only for a response without a body. */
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

  /** Sending it again won't help. */
  get lasting(): boolean {
    return !(
      isLarkTransientError(this) ||
      isLarkTokenExpiredError(this) ||
      isLarkPassingSendError(this)
    )
  }
}

export const isLarkTokenExpiredError = (error: unknown): boolean =>
  error instanceof LarkApiError && error.code !== null && TOKEN_EXPIRED_CODES.has(error.code)

export const isLarkPassingSendError = (error: unknown): boolean =>
  error instanceof LarkApiError && error.code !== null && PASSING_SEND_CODES.has(error.code)

export const isLarkRateLimitError = (error: unknown): error is LarkApiError =>
  error instanceof LarkApiError &&
  !isLarkQuotaExceededError(error) &&
  (error.httpStatus === 429 || error.code === RATE_LIMIT_CODE)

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

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.()
  })

export type LarkRestClientOptions = {
  appId: string
  appSecret: string
  region: LarkRegion
  baseUrl?: string
  fetchImpl?: typeof mainSessionFetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  maxRateLimitRetries?: number
  timeoutMs?: number
  /** The monthly quota pause began or ended. */
  onQuotaChange?: () => void
}

type RetryOptions = {
  maxRateLimitRetries?: number
  assertCurrent?: () => void
}

export class LarkHttpTransport {
  readonly appId: string
  readonly region: LarkRegion
  readonly baseUrl: string
  /** The App ID that the server knows. */
  readonly wireAppId: string
  private readonly serverAddress: string | undefined
  private readonly appSecret: string
  private readonly fetchImpl: typeof mainSessionFetch
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly maxRateLimitRetries: number
  private readonly timeoutMs: number
  private tokenCache: { token: string; refreshAt: number } | null = null
  private inflightToken: Promise<string> | null = null
  private readonly errorRing: LarkApiErrorRecord[] = []
  private readonly quota: LarkQuotaPause

  constructor(options: LarkRestClientOptions) {
    this.appId = options.appId
    this.appSecret = options.appSecret
    this.region = options.region
    const { appId, serverAddress } = larkAppOfKey(options.appId)
    this.wireAppId = appId
    this.serverAddress = serverAddress
    this.baseUrl = serverAddress
      ? `https://${serverAddress}`
      : resolveLarkEndpoints(larkEndpoints(options.region).openApiBaseUrl, options.baseUrl)
          .apiBaseUrl
    this.fetchImpl = options.fetchImpl ?? mainSessionFetch
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? defaultSleep
    this.maxRateLimitRetries = options.maxRateLimitRetries ?? DEFAULT_MAX_RATE_LIMIT_RETRIES
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.quota = new LarkQuotaPause(this.appId, this.now, options.onQuotaChange)
  }

  /** Orca's id of an app that this server names. */
  localAppId = (appId: string): string => larkAppKey(appId, this.serverAddress)

  quotaPause = () => this.quota.delayMs()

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
    options?: RetryOptions & { timeoutMs?: number }
  ): Promise<LarkRawRecord> {
    return this.executeWithAuthRetry(async (token) => {
      const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json; charset=utf-8'
      }
      const init = {
        method,
        headers,
        beforeSend: options?.assertCurrent,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      }
      return this.request(
        path,
        init,
        (response) => this.readJsonResponse(path, response),
        options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined
      )
    }, options)
  }

  authedMultipart(path: string, body: FormData, options?: RetryOptions): Promise<LarkRawRecord> {
    return this.executeWithAuthRetry(
      (token) =>
        this.request(
          path,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body,
            beforeSend: options?.assertCurrent
          },
          (response) => this.readJsonResponse(path, response),
          { timeoutMs: Math.max(this.timeoutMs, UPLOAD_TIMEOUT_MS) }
        ),
      options
    )
  }

  authedBinary(
    path: string,
    options: { maxBytes: number; signal?: AbortSignal }
  ): Promise<{ bytes: Buffer; contentType?: string }> {
    return this.executeWithAuthRetry(async (token) => {
      const init: RequestInit = {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        redirect: 'error'
      }
      return this.request(
        path,
        init,
        async (response) => {
          const result = await readLarkBinaryResponse(response, options.maxBytes)
          if (!result.ok) {
            const resetSec = parseResetSeconds(response.headers)
            throw this.recordError(path, response.status, result.error, resetSec)
          }
          return { bytes: result.bytes, contentType: result.contentType }
        },
        { signal: options.signal, timeoutMs: Math.max(this.timeoutMs, BINARY_TIMEOUT_MS) }
      )
    })
  }

  private async fetchTenantAccessToken(): Promise<string> {
    const path = '/open-apis/auth/v3/tenant_access_token/internal'
    const init: MainHttpFetchInit = {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: this.wireAppId, app_secret: this.appSecret })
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
    { maxRateLimitRetries = this.maxRateLimitRetries, assertCurrent }: RetryOptions = {}
  ): Promise<T> {
    let tokenRefreshed = false
    for (let rateAttempt = 0; ; rateAttempt += 1) {
      try {
        return await this.quota.run(async () => {
          assertCurrent?.()
          const token = await this.getTenantAccessToken()
          assertCurrent?.()
          return work(token)
        })
      } catch (error) {
        if (!tokenRefreshed && isLarkTokenExpiredError(error)) {
          this.tokenCache = null
          tokenRefreshed = true
          rateAttempt -= 1
          continue
        }
        if (isLarkRateLimitError(error) && rateAttempt < maxRateLimitRetries) {
          // A server-sent reset is capped too: a large one would park the send and its caller.
          const waitSec = Math.min(MAX_RATE_LIMIT_WAIT_SEC, error.retryAfterSec ?? 2 ** rateAttempt)
          await this.sleep(Math.max(10, waitSec * 1_000))
          continue
        }
        throw error
      }
    }
  }

  private async readJsonResponse(path: string, response: Response): Promise<LarkRawRecord> {
    const text = await response.text()
    const parsed = tryParseRecord(text)
    const code = asLarkNumber(parsed?.code) ?? null
    if (!response.ok || (code !== null && code !== 0)) {
      const resetSec = parseResetSeconds(response.headers)
      throw this.recordError(path, response.status, parsed, resetSec, text ? undefined : '')
    }
    return parsed ?? {}
  }

  private recordError(
    path: string,
    httpStatus: number,
    parsed: LarkRawRecord | null,
    retryAfterSec: number | null = null,
    fallback = `HTTP ${httpStatus}`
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
      apiMessage: asLarkString(parsed?.msg) ?? fallback,
      path: cleanPath,
      retryAfterSec
    })
  }

  /** The timeout covers the body read too: a stalled body would otherwise never end. */
  private async request<T>(
    path: string,
    init: MainHttpFetchInit,
    read: (response: Response) => Promise<T>,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? this.timeoutMs)
    timer.unref?.()
    const signal = options?.signal
      ? AbortSignal.any([options.signal, controller.signal])
      : controller.signal
    try {
      const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`
      return await read(
        await this.fetchImpl(url, {
          ...init,
          // Nothing that a company's own server is sent may follow a redirect elsewhere.
          ...(this.serverAddress ? { redirect: 'error' as const } : {}),
          signal
        })
      )
    } finally {
      clearTimeout(timer)
    }
  }
}
