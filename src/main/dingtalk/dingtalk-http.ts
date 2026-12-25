import { setTimeout as delay } from 'node:timers/promises'
import { mainSessionFetch } from '../network/main-session-fetch'

export type DingTalkFailure = 'auth_error' | 'rate_limit' | 'rejected' | 'unavailable'

export class DingTalkRequestError extends Error {
  constructor(
    readonly kind: DingTalkFailure,
    readonly status = 0
  ) {
    super(kind)
  }
}

export function dingTalkRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function dingTalkString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function businessFailure(body: unknown): string | undefined {
  if (Array.isArray(body)) {
    for (const item of body) {
      const failure = businessFailure(item)
      if (failure) {
        return failure
      }
    }
    return undefined
  }
  const record = dingTalkRecord(body)
  if (!record) {
    return undefined
  }
  const code = record.errcode ?? record.code ?? record.errorCode
  if (
    record.success === false ||
    (code != null && !['0', '200', 'OK', 'Success', 'SUCCESS'].includes(String(code)))
  ) {
    return typeof code === 'string' && code.length ? code : 'rejected'
  }
  // Each Orca DM targets one staff ID, so a nonempty recipient list means the send failed.
  if (Array.isArray(record.invalidStaffIdList) && record.invalidStaffIdList.length) {
    return 'rejected'
  }
  if (Array.isArray(record.flowControlledStaffIdList) && record.flowControlledStaffIdList.length) {
    return 'QpsLimit'
  }
  return businessFailure(record.result)
}

function classify(status: number, failure: string): DingTalkFailure {
  if (
    /invalidClientIdOrSecret|authFailed|InvalidAccessToken|AccessTokenExpired/i.test(failure) ||
    status === 401
  ) {
    return 'auth_error'
  }
  if (status === 429 || /QpsLimit/i.test(failure)) {
    return 'rate_limit'
  }
  return status >= 500 ? 'unavailable' : 'rejected'
}

export type DingTalkHttpOptions = {
  baseUrl?: string
  fetch?: typeof fetch
  onFailure?: (kind: DingTalkFailure) => void
}

export class DingTalkHttp {
  constructor(private readonly options: DingTalkHttpOptions = {}) {}

  async request(
    path: string,
    payload: object,
    options: {
      method?: 'POST' | 'PUT' | 'GET'
      token?: string
      signal?: AbortSignal
      legacyParams?: Record<string, string>
    } = {}
  ): Promise<Record<string, unknown>> {
    for (let attempt = 0; ; attempt++) {
      let response: Response
      let data: unknown
      try {
        const timeout = AbortSignal.timeout(12_000)
        const origin = options.legacyParams
          ? 'https://oapi.dingtalk.com'
          : 'https://api.dingtalk.com'
        const url = new URL(path, this.options.baseUrl ?? origin)
        if (options.legacyParams) {
          url.search = new URLSearchParams(options.legacyParams).toString()
        }
        response = await (this.options.fetch ?? mainSessionFetch)(url, {
          method: options.method ?? 'POST',
          body: options.method === 'GET' ? undefined : JSON.stringify(payload),
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            ...(options.token ? { 'x-acs-dingtalk-access-token': options.token } : {})
          },
          redirect: 'error',
          signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
        })
        data = await response.json().catch(() => undefined)
      } catch {
        this.options.onFailure?.('unavailable')
        throw new DingTalkRequestError('unavailable')
      }
      const item = dingTalkRecord(data)
      const failure = businessFailure(data)
      if (response.ok && !failure && item) {
        return item
      }
      const kind = classify(response.status, failure ?? '')
      this.options.onFailure?.(kind)
      if (kind !== 'rate_limit' || attempt > 0) {
        throw new DingTalkRequestError(kind, response.status)
      }
      const header = response.headers.get('retry-after')
      const seconds = header?.trim() ? Number(header) : Number.NaN
      await delay(
        Number.isFinite(seconds) ? Math.max(0, Math.min(10, seconds)) * 1_000 : 2_000,
        undefined,
        {
          signal: options.signal,
          ref: false
        }
      )
    }
  }
}
