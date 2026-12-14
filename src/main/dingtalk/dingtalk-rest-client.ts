// Authenticated DingTalk OpenAPI client: token cache, rate-limit retry, 200-body failure checks, error ring.
import { DINGTALK_API_BASE_URL } from '../../shared/connector-bot-dingtalk-contract'
import { mainSessionFetch } from '../network/main-session-fetch'
import {
  DingTalkApiError,
  asDingTalkString,
  bodyFailureCode,
  defaultSleep,
  isDingTalkCredentialError,
  isDingTalkWebhookUrl,
  isRateLimit,
  tryParseRecord,
  TOKEN_REJECTED_CODES,
  type DingTalkApiErrorRecord,
  type DingTalkRawRecord
} from './dingtalk-http'

const DEFAULT_TIMEOUT_MS = 15_000
const MAX_RECORDED_ERRORS = 20
const TOKEN_REFRESH_LEAD_MS = 300_000
const RATE_LIMIT_WAIT_MS = 2_000

export {
  DingTalkApiError,
  asDingTalkRecord,
  asDingTalkString,
  isDingTalkCredentialCode,
  isDingTalkCredentialError,
  isDingTalkTransientError,
  isDingTalkWebhookUrl,
  type DingTalkApiErrorRecord,
  type DingTalkRawRecord
} from './dingtalk-http'

export type DingTalkTarget =
  | { kind: 'dm'; staffId: string }
  | { kind: 'group'; openConversationId: string }

export type DingTalkRestClientOptions = {
  clientId: string
  clientSecret: string
  baseUrl?: string
  fetchImpl?: typeof fetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
}

export class DingTalkRestClient {
  readonly clientId: string
  private readonly clientSecret: string
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly timeoutMs: number
  private token: { value: string; expiresAt: number } | null = null
  private tokenInFlight: Promise<string> | null = null
  private readonly errors: DingTalkApiErrorRecord[] = []

  constructor(options: DingTalkRestClientOptions) {
    this.clientId = options.clientId
    this.clientSecret = options.clientSecret
    this.baseUrl = (options.baseUrl ?? DINGTALK_API_BASE_URL).replace(/\/+$/, '')
    this.fetchImpl = options.fetchImpl ?? mainSessionFetch
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? defaultSleep
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  lastErrors(): DingTalkApiErrorRecord[] {
    return [...this.errors]
  }

  private record(error: DingTalkApiError): DingTalkApiError {
    this.errors.push({
      at: this.now(),
      path: error.path,
      httpStatus: error.httpStatus,
      code: error.code
    })
    if (this.errors.length > MAX_RECORDED_ERRORS) {
      this.errors.shift()
    }
    return error
  }

  private async rawRequest(
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    path: string,
    body: unknown,
    headers: Record<string, string>
  ): Promise<DingTalkRawRecord> {
    const res = await this.fetchImpl(url, {
      method,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(this.timeoutMs)
    })
    const parsed = tryParseRecord(await res.text())
    if (!res.ok) {
      throw this.record(
        new DingTalkApiError({
          httpStatus: res.status,
          code: asDingTalkString(parsed?.code) ?? null,
          path
        })
      )
    }
    const failure = bodyFailureCode(parsed)
    if (failure) {
      throw this.record(new DingTalkApiError({ httpStatus: res.status, code: failure, path }))
    }
    return parsed ?? {}
  }

  /** A cached access token, refreshed five minutes early; concurrent callers share one fetch. */
  accessToken(): Promise<string> {
    if (this.token && this.now() < this.token.expiresAt - TOKEN_REFRESH_LEAD_MS) {
      return Promise.resolve(this.token.value)
    }
    this.tokenInFlight ??= this.fetchToken().finally(() => {
      this.tokenInFlight = null
    })
    return this.tokenInFlight
  }

  private async fetchToken(): Promise<string> {
    const path = '/v1.0/oauth2/accessToken'
    const body = await this.rawRequest(
      'POST',
      `${this.baseUrl}${path}`,
      path,
      { appKey: this.clientId, appSecret: this.clientSecret },
      {}
    )
    const value = asDingTalkString(body.accessToken)
    if (!value) {
      throw this.record(new DingTalkApiError({ httpStatus: 200, code: 'missing_token', path }))
    }
    const expireIn = typeof body.expireIn === 'number' && body.expireIn > 0 ? body.expireIn : 7200
    this.token = { value, expiresAt: this.now() + expireIn * 1_000 }
    return value
  }

  /** Whether DingTalk accepts these credentials; transient failures throw. */
  async probe(): Promise<{ status: 'ok' } | { status: 'auth_error' }> {
    try {
      this.token = null
      await this.accessToken()
      return { status: 'ok' }
    } catch (error) {
      if (isDingTalkCredentialError(error)) {
        return { status: 'auth_error' }
      }
      throw error
    }
  }

  async call(method: 'POST' | 'PUT', path: string, body: unknown): Promise<DingTalkRawRecord> {
    let tokenRetried = false
    let rateRetried = false
    for (;;) {
      const token = await this.accessToken()
      try {
        return await this.rawRequest(method, `${this.baseUrl}${path}`, path, body, {
          'x-acs-dingtalk-access-token': token
        })
      } catch (error) {
        if (!(error instanceof DingTalkApiError)) {
          throw error
        }
        if (
          !tokenRetried &&
          (error.httpStatus === 401 ||
            (error.code !== null && TOKEN_REJECTED_CODES.has(error.code)))
        ) {
          tokenRetried = true
          this.token = null
          continue
        }
        if (!rateRetried && isRateLimit(error)) {
          rateRetried = true
          await this.sleep(RATE_LIMIT_WAIT_MS)
          continue
        }
        throw error
      }
    }
  }

  send(
    target: DingTalkTarget,
    msgKey: string,
    msgParam: Record<string, unknown>
  ): Promise<unknown> {
    // msgParam must be a JSON string; an object is rejected with HTTP 400.
    const param = JSON.stringify(msgParam)
    return target.kind === 'dm'
      ? this.call('POST', '/v1.0/robot/oToMessages/batchSend', {
          robotCode: this.clientId,
          userIds: [target.staffId],
          msgKey,
          msgParam: param
        })
      : this.call('POST', '/v1.0/robot/groupMessages/send', {
          robotCode: this.clientId,
          openConversationId: target.openConversationId,
          msgKey,
          msgParam: param
        })
  }

  sendMarkdown(target: DingTalkTarget, title: string, text: string): Promise<unknown> {
    return this.send(target, 'sampleMarkdown', { title, text })
  }

  sendText(target: DingTalkTarget, content: string): Promise<unknown> {
    return this.send(target, 'sampleText', { content })
  }

  /** Quick reply on an inbound message's session webhook; refuses any non-DingTalk URL. */
  async replyWebhook(sessionWebhook: string, text: string): Promise<void> {
    if (!isDingTalkWebhookUrl(sessionWebhook)) {
      throw new DingTalkApiError({
        httpStatus: 0,
        code: 'untrusted_webhook',
        path: '/session-webhook'
      })
    }
    const token = await this.accessToken()
    await this.rawRequest(
      'POST',
      sessionWebhook,
      '/session-webhook',
      { msgtype: 'text', text: { content: text } },
      { 'x-acs-dingtalk-access-token': token }
    )
  }
}
