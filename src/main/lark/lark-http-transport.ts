// Authenticated fetch transport for Feishu/Lark Open APIs: token cache, 429 backoff, and error ring.
import { larkEndpoints, type LarkRegion } from '../../shared/connector-bot-lark-contract'
import { mainSessionFetch } from '../network/main-session-fetch'
import {
  asLarkNumber,
  asLarkString,
  createLarkDeadlineScope,
  isLarkRateLimitError,
  isLarkTokenExpiredError,
  larkAbortError,
  LarkApiError,
  parseResetSeconds,
  raceWithSignal,
  readLarkBinaryResponse,
  tryParseRecord,
  type LarkApiErrorRecord,
  type LarkDeadlineScope,
  type LarkRawRecord
} from './lark-http-response'

import { LarkQuotaPause } from './lark-quota-pause'

export {
  asLarkNumber,
  asLarkRecord,
  asLarkString,
  isLarkAuthError,
  isLarkAuthErrorCode,
  isLarkPermissionPendingError,
  isLarkTokenExpiredError,
  isLarkTransientError,
  LarkApiError,
  type LarkApiErrorRecord,
  type LarkRawRecord
} from './lark-http-response'
export { isLarkQuotaExceededError, LarkQuotaPausedError } from './lark-quota-pause'

const DEFAULT_TIMEOUT_MS = 15_000
const BINARY_TIMEOUT_MS = 30_000
const UPLOAD_TIMEOUT_MS = 120_000
const DEFAULT_MAX_RATE_LIMIT_RETRIES = 3
const MAX_RECORDED_ERRORS = 20
const TOKEN_REFRESH_LEAD_MS = 300_000
const MAX_RATE_LIMIT_WAIT_SEC = 30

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
  private readonly timeoutMs: number
  private tokenCache: { token: string; refreshAt: number } | null = null
  private inflightToken: Promise<string> | null = null
  private readonly errorRing: LarkApiErrorRecord[] = []
  private readonly quota: LarkQuotaPause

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
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.quota = new LarkQuotaPause(this.appId, this.now)
  }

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
    options?: { maxRateLimitRetries?: number; timeoutMs?: number; signal?: AbortSignal }
  ): Promise<LarkRawRecord> {
    const scope = createLarkDeadlineScope(this.now, options)
    return this.executeWithAuthRetry(
      async (token, remainingTimeoutMs) => {
        const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
        if (body !== undefined) {
          headers['Content-Type'] = 'application/json; charset=utf-8'
        }
        const init = {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {})
        }
        return this.request(path, init, (response) => this.readJsonResponse(path, response), {
          ...(scope.signal ? { signal: scope.signal } : {}),
          ...(remainingTimeoutMs !== undefined ? { timeoutMs: remainingTimeoutMs } : {})
        })
      },
      { maxRateLimitRetries: options?.maxRateLimitRetries, scope }
    ).finally(() => scope.dispose())
  }

  authedMultipart(path: string, body: FormData): Promise<LarkRawRecord> {
    return this.executeWithAuthRetry((token) =>
      this.request(
        path,
        { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body },
        (response) => this.readJsonResponse(path, response),
        { timeoutMs: Math.max(this.timeoutMs, UPLOAD_TIMEOUT_MS) }
      )
    )
  }

  authedBinary(
    path: string,
    options: { maxBytes: number; signal?: AbortSignal }
  ): Promise<{ bytes: Buffer; contentType?: string }> {
    const scope = createLarkDeadlineScope(this.now, { signal: options.signal })
    return this.executeWithAuthRetry(
      async (token) =>
        this.request(
          path,
          { method: 'GET', headers: { Authorization: `Bearer ${token}` }, redirect: 'error' },
          async (response) => {
            const result = await readLarkBinaryResponse(response, options.maxBytes)
            if (!result.ok) {
              throw this.recordError(
                path,
                response.status,
                result.error,
                parseResetSeconds(response.headers)
              )
            }
            return { bytes: result.bytes, contentType: result.contentType }
          },
          { signal: options.signal, timeoutMs: Math.max(this.timeoutMs, BINARY_TIMEOUT_MS) }
        ),
      { scope }
    )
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
    work: (token: string, remainingTimeoutMs?: number) => Promise<T>,
    options: { maxRateLimitRetries?: number; scope?: LarkDeadlineScope } = {}
  ): Promise<T> {
    const maxRateLimitRetries = options.maxRateLimitRetries ?? this.maxRateLimitRetries
    const scope = options.scope
    let tokenRefreshed = false
    for (let rateAttempt = 0; ; rateAttempt += 1) {
      scope?.check(this.now)
      try {
        return await this.quota.run(async () => {
          const token = await raceWithSignal(this.getTenantAccessToken(), scope?.signal)
          return work(token, scope?.check(this.now))
        })
      } catch (error) {
        scope?.check(this.now)
        if (!tokenRefreshed && isLarkTokenExpiredError(error)) {
          this.tokenCache = null
          tokenRefreshed = true
          rateAttempt -= 1
          continue
        }
        if (
          error instanceof LarkApiError &&
          isLarkRateLimitError(error) &&
          rateAttempt < maxRateLimitRetries
        ) {
          // A server-sent reset is capped too: a large one would park the send and its caller.
          const waitSec = Math.min(MAX_RATE_LIMIT_WAIT_SEC, error.retryAfterSec ?? 2 ** rateAttempt)
          const waitMs = Math.max(10, waitSec * 1_000)
          if (scope?.deadlineAt !== undefined && this.now() + waitMs >= scope.deadlineAt) {
            throw error
          }
          await raceWithSignal(this.sleep(waitMs), scope?.signal)
          scope?.check(this.now)
          continue
        }
        throw error
      }
    }
  }

  private async readJsonResponse(path: string, response: Response): Promise<LarkRawRecord> {
    const parsed = tryParseRecord(await response.text())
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
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<T> {
    if (options?.signal?.aborted) {
      throw larkAbortError(options.signal)
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? this.timeoutMs)
    timer.unref?.()
    const signal = options?.signal
      ? AbortSignal.any([options.signal, controller.signal])
      : controller.signal
    try {
      const url = `${this.baseUrl}${path}`
      return await read(await this.fetchImpl(url, { ...init, signal }))
    } finally {
      clearTimeout(timer)
    }
  }
}
