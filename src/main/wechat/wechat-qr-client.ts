// iLink self-bind QR login: fetch a bot QR code, long-poll its scan status. Mirrors the
// openclaw-weixin bridge's protocol (self-bind: no bot_spam_ticket, empty local_token_list).
import { WECHAT_ILINK_BASE_URL } from './wechat-api-client'

/** The `bot_type` this channel build uses for QR binding. */
export const WECHAT_QR_BOT_TYPE = '3'
const QR_LONG_POLL_TIMEOUT_MS = 35_000
const QR_DEFAULT_TIMEOUT_MS = 15_000
/** How long a session may wait for a scan before its code dies; the server expires first anyway. */
export const WECHAT_QR_SESSION_TTL_MS = 480_000

export type WechatQrPollStatus =
  | 'wait'
  | 'scaned'
  | 'confirmed'
  | 'expired'
  | 'scaned_but_redirect'
  | 'need_verifycode'
  | 'confirmed_but_need_verifycode'
  | 'verify_code_blocked'
  | 'binded_redirect'

export type WechatQrStartResponse = {
  qrcode: string
  qrcodeImgContent: string
}

export type WechatQrStatusResponse = {
  status: WechatQrPollStatus
  botToken?: string
  ilinkBotId?: string
  baseurl?: string
  ilinkUserId?: string
  redirectHost?: string
}

export type WechatQrClientOptions = {
  baseUrl?: string
  timeoutMs?: number
  fetchFn?: typeof fetch
}

export class WechatQrClient {
  private readonly baseUrl: string
  private readonly fetchFn: typeof fetch
  private readonly timeoutMs: number

  constructor(options: WechatQrClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? WECHAT_ILINK_BASE_URL).replace(/\/+$/, '')
    this.fetchFn = options.fetchFn ?? fetch
    this.timeoutMs = options.timeoutMs ?? QR_DEFAULT_TIMEOUT_MS
  }

  /** Self-bind QR: an empty local_token_list, no spam ticket, and the bot_type query param. */
  async start(): Promise<WechatQrStartResponse> {
    const res = await this.post<Record<string, unknown>>(
      `${this.baseUrl}/ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(WECHAT_QR_BOT_TYPE)}`,
      { local_token_list: [] },
      { timeoutMs: this.timeoutMs }
    )
    const qrcode = typeof res.qrcode === 'string' ? res.qrcode.trim() : ''
    const qrcodeImgContent =
      typeof res.qrcode_img_content === 'string' ? res.qrcode_img_content.trim() : ''
    if (!qrcode || !qrcodeImgContent) {
      throw new Error('wechat_qr_missing')
    }
    return { qrcode, qrcodeImgContent }
  }

  /** One 35s long-poll of the scan status; a gateway hiccup reads as still waiting. */
  async pollStatus(qrcode: string, verifyCode?: string): Promise<WechatQrStatusResponse> {
    let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`
    if (verifyCode) {
      endpoint += `&verify_code=${encodeURIComponent(verifyCode)}`
    }
    try {
      const res = await this.get<Record<string, unknown>>(endpoint, {
        timeoutMs: QR_LONG_POLL_TIMEOUT_MS
      })
      const status = typeof res.status === 'string' ? res.status : undefined
      if (!status) {
        return { status: 'wait' }
      }
      return {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `status` strings the gateway sends reach here; the union covers them.
        status: status as WechatQrPollStatus,
        ...(typeof res.bot_token === 'string' ? { botToken: res.bot_token } : {}),
        ...(typeof res.ilink_bot_id === 'string' ? { ilinkBotId: res.ilink_bot_id } : {}),
        ...(typeof res.baseurl === 'string' ? { baseurl: res.baseurl } : {}),
        ...(typeof res.ilink_user_id === 'string' ? { ilinkUserId: res.ilink_user_id } : {}),
        ...(typeof res.redirect_host === 'string' ? { redirectHost: res.redirect_host } : {})
      }
    } catch {
      // Long-poll timeout or a gateway blip: keep waiting; the server holds the session.
      return { status: 'wait' }
    }
  }

  private async post<T>(url: string, body: unknown, options: { timeoutMs: number }): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs)
    try {
      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the endpoint's JSON shape is the response type; callers pass the matching T.
      return (await readJson(res)) as T
    } finally {
      clearTimeout(timer)
    }
  }

  private async get<T>(path: string, options: { timeoutMs: number }): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs)
    try {
      const res = await this.fetchFn(`${this.baseUrl}/${path}`, {
        method: 'GET',
        signal: controller.signal
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the endpoint's JSON shape is the response type; callers pass the matching T.
      return (await readJson(res)) as T
    } finally {
      clearTimeout(timer)
    }
  }
}

async function readJson(res: Response): Promise<unknown> {
  const rawText = await res.text()
  if (!res.ok) {
    throw new Error(`wechat_qr_http_${res.status}: ${rawText.slice(0, 120)}`)
  }
  try {
    return JSON.parse(rawText)
  } catch {
    throw new Error('wechat_qr_unreadable')
  }
}
