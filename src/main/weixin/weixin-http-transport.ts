// Minimal JSON-over-HTTPS transport for the Weixin bot API: official hosts only, no SDK, no bridge.
import {
  loopbackWeixinBaseUrl,
  trustedWeixinBaseUrl,
  WEIXIN_APP_ID,
  WEIXIN_CHANNEL_VERSION,
  WeixinApiError
} from './weixin-api-types'

export type WeixinTransportOptions = {
  /** Overrides the official API base; it still has to pass the official-host check. */
  baseUrl?: string
  /** Test seam: accept an http loopback base, for the offline fake server only. */
  allowLoopbackBase?: boolean
  token?: string
  channelVersion?: string
  fetchFn?: typeof fetch
  randomUint32?: () => number
  now?: () => number
}

type RequestOptions = {
  signal?: AbortSignal
  timeoutMs?: number
  /** Bot requests carry `Authorization` and `base_info`; QR requests do not. */
  authenticated?: boolean
}

const DEFAULT_TIMEOUT_MS = 15_000

/** `0x00MMNNPP` as the decimal string the app header wants. */
export function weixinClientVersionHeader(version = WEIXIN_CHANNEL_VERSION): string {
  const match = /^[vV]?(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
  const major = match ? Math.min(255, Number(match[1])) : 0
  const minor = match ? Math.min(255, Number(match[2])) : 0
  const patch = match ? Math.min(255, Number(match[3])) : 0
  return String((major << 16) | (minor << 8) | patch)
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError' || error.name === 'AbortSignal')
  )
}

export class WeixinHttpTransport {
  private readonly baseUrl: string
  private readonly token: string | undefined
  private readonly channelVersion: string
  private readonly fetchFn: typeof fetch
  private readonly randomUint32: () => number

  constructor(options: WeixinTransportOptions = {}) {
    const base = options.baseUrl ?? ''
    this.baseUrl =
      trustedWeixinBaseUrl(base) ??
      (options.allowLoopbackBase ? loopbackWeixinBaseUrl(base) : null) ??
      ''
    if (options.baseUrl && !this.baseUrl) {
      throw new WeixinApiError('url_rejected', 'init', 0, 'Untrusted Weixin API base URL')
    }
    this.token = options.token
    this.channelVersion = options.channelVersion ?? WEIXIN_CHANNEL_VERSION
    this.fetchFn = options.fetchFn ?? fetch
    this.randomUint32 =
      options.randomUint32 ?? (() => Math.floor(Math.random() * 0x1_0000_0000) >>> 0)
  }

  /** The official base, or the configured one once it passed the check. */
  base(): string {
    return this.baseUrl || trustedWeixinBaseUrl('https://ilinkai.weixin.qq.com')!
  }

  appHeaders(): Record<string, string> {
    return {
      'iLink-App-Id': WEIXIN_APP_ID,
      'iLink-App-ClientVersion': weixinClientVersionHeader(this.channelVersion)
    }
  }

  jsonHeaders(authenticated: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      AuthorizationType: 'ilink_bot_token',
      'X-WECHAT-UIN': Buffer.from(String(this.randomUint32()), 'utf8').toString('base64'),
      ...this.appHeaders()
    }
    if (authenticated && this.token) {
      headers.Authorization = `Bearer ${this.token}`
    }
    return headers
  }

  async postJson(
    method: string,
    path: string,
    body: unknown,
    options: RequestOptions = {}
  ): Promise<unknown> {
    const authenticated = options.authenticated ?? true
    return await this.request(
      method,
      {
        url: `${this.base()}${path}`,
        init: {
          method: 'POST',
          headers: this.jsonHeaders(authenticated),
          body: JSON.stringify(body)
        }
      },
      options
    )
  }

  async getJson(
    method: string,
    path: string,
    params: Record<string, string | undefined>,
    options: RequestOptions = {}
  ): Promise<unknown> {
    const search = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        search.set(key, value)
      }
    }
    const query = search.toString()
    return await this.request(
      method,
      {
        url: `${this.base()}${path}${query ? `?${query}` : ''}`,
        init: { method: 'GET', headers: this.appHeaders() }
      },
      options
    )
  }

  private async request(
    method: string,
    request: { url: string; init: RequestInit },
    options: RequestOptions
  ): Promise<unknown> {
    const controller = new AbortController()
    const onOuterAbort = () => controller.abort()
    options.signal?.addEventListener('abort', onOuterAbort, { once: true })
    if (options.signal?.aborted) {
      controller.abort()
    }
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    timer.unref?.()
    let response: Response
    try {
      response = await this.fetchFn(request.url, { ...request.init, signal: controller.signal })
    } catch (error) {
      if (isAbortError(error)) {
        throw new WeixinApiError('timeout', method, 0, 'Weixin request timed out')
      }
      throw new WeixinApiError(
        'network',
        method,
        0,
        error instanceof Error ? error.message : 'Weixin request failed'
      )
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onOuterAbort)
    }
    if (!response.ok) {
      throw new WeixinApiError(
        response.status === 401 || response.status === 403 ? 'unauthorized' : 'http',
        method,
        response.status,
        `Weixin API answered HTTP ${response.status}`
      )
    }
    const text = await response.text()
    if (!text.trim()) {
      return {}
    }
    try {
      return JSON.parse(text)
    } catch {
      throw new WeixinApiError('http', method, response.status, 'Weixin API answered non-JSON')
    }
  }
}

/** Response codes the protocol documents as failures, checked the way each endpoint's client does. */
export function weixinBusinessError(body: unknown): { ret: number; message: string } | null {
  if (typeof body !== 'object' || body === null) {
    return null
  }
  const record = body as Record<string, unknown>
  const ret = typeof record.ret === 'number' ? record.ret : undefined
  const errcode = typeof record.errcode === 'number' ? record.errcode : undefined
  const code = ret !== undefined && ret !== 0 ? ret : errcode
  if (code === undefined || code === 0) {
    return null
  }
  const message = typeof record.errmsg === 'string' && record.errmsg ? record.errmsg : `ret ${code}`
  return { ret: code, message }
}
