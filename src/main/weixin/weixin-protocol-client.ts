// The Weixin bot endpoints Orca uses: bind QR, long-poll cursor reads, text sends and lifecycle notes.
import { randomBytes } from 'node:crypto'
import {
  trustedWeixinBaseUrl,
  WEIXIN_BOT_AGENT,
  WEIXIN_CHANNEL_VERSION,
  type WeixinGetUpdatesResult,
  type WeixinMessage,
  type WeixinQrCode,
  type WeixinQrStatus,
  WeixinApiError
} from './weixin-api-types'
import {
  WeixinHttpTransport,
  weixinBusinessError,
  type WeixinTransportOptions
} from './weixin-http-transport'

/** The protocol's own long-poll bound for a QR status request. */
export const WEIXIN_QR_POLL_TIMEOUT_MS = 35_000
export const WEIXIN_QR_LONG_POLL_TIMEOUT_MS = 40_000
export const WEIXIN_UPDATES_TIMEOUT_MS = 40_000

export const WEIXIN_SESSION_PAUSED_RET = -14

export type WeixinProtocolClientOptions = WeixinTransportOptions & { botAgent?: string }

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export class WeixinProtocolClient {
  private readonly transport: WeixinHttpTransport
  private readonly botAgent: string
  private readonly channelVersion: string

  constructor(private readonly options: WeixinProtocolClientOptions = {}) {
    this.transport = new WeixinHttpTransport(options)
    this.botAgent = options.botAgent ?? WEIXIN_BOT_AGENT
    this.channelVersion = options.channelVersion ?? WEIXIN_CHANNEL_VERSION
  }

  /** A client for a server-named host (QR redirects); null when that host is not official. */
  forBaseUrl(baseUrl: string): WeixinProtocolClient | null {
    const trusted = trustedWeixinBaseUrl(baseUrl)
    if (!trusted) {
      return null
    }
    return new WeixinProtocolClient({ ...this.options, baseUrl: trusted })
  }

  baseInfo(): { channel_version: string; bot_agent: string } {
    return { channel_version: this.channelVersion, bot_agent: this.botAgent }
  }

  async getBotQrcode(options: { signal?: AbortSignal } = {}): Promise<WeixinQrCode> {
    const body = await this.transport.postJson(
      'getBotQrcode',
      '/ilink/bot/get_bot_qrcode?bot_type=3',
      { local_token_list: [] },
      { authenticated: false, signal: options.signal, timeoutMs: 20_000 }
    )
    const record = asRecord(body)
    const failure = weixinBusinessError(body)
    if (failure) {
      throw new WeixinApiError('business', 'getBotQrcode', 200, failure.message, failure.ret)
    }
    const qrcode = asString(record.qrcode)
    const qrcodeImageContent = asString(record.qrcode_img_content)
    if (!qrcode || !qrcodeImageContent) {
      throw new WeixinApiError(
        'business',
        'getBotQrcode',
        200,
        'Bind QR code missing from response'
      )
    }
    return { qrcode, qrcodeImageContent }
  }

  async getQrcodeStatus(params: {
    qrcode: string
    verifyCode?: string
    signal?: AbortSignal
  }): Promise<WeixinQrStatus> {
    const body = await this.transport.getJson(
      'getQrcodeStatus',
      '/ilink/bot/get_qrcode_status',
      { qrcode: params.qrcode, verify_code: params.verifyCode },
      { signal: params.signal, timeoutMs: WEIXIN_QR_LONG_POLL_TIMEOUT_MS }
    )
    const record = asRecord(body)
    return {
      status: asString(record.status) ?? 'wait',
      ...(asString(record.bot_token) ? { botToken: asString(record.bot_token)! } : {}),
      ...(asString(record.ilink_bot_id) ? { ilinkBotId: asString(record.ilink_bot_id)! } : {}),
      ...(asString(record.baseurl) ? { baseurl: asString(record.baseurl)! } : {}),
      ...(asString(record.ilink_user_id) ? { ilinkUserId: asString(record.ilink_user_id)! } : {}),
      ...(asString(record.redirect_host) ? { redirectHost: asString(record.redirect_host)! } : {})
    }
  }

  /** A timeout or cancel is an empty poll, as the protocol's own monitor treats it. */
  async getUpdates(params: {
    cursor: string
    signal?: AbortSignal
    timeoutMs?: number
  }): Promise<WeixinGetUpdatesResult> {
    try {
      const body = await this.transport.postJson(
        'getUpdates',
        '/ilink/bot/getupdates',
        { get_updates_buf: params.cursor, base_info: this.baseInfo() },
        {
          signal: params.signal,
          timeoutMs: params.timeoutMs ?? WEIXIN_UPDATES_TIMEOUT_MS
        }
      )
      const record = asRecord(body)
      const failure = weixinBusinessError(body)
      if (failure) {
        throw new WeixinApiError(
          failure.ret === WEIXIN_SESSION_PAUSED_RET ? 'session_paused' : 'business',
          'getUpdates',
          200,
          failure.message,
          failure.ret
        )
      }
      const messages = Array.isArray(record.msgs)
        ? record.msgs.filter((entry): entry is WeixinMessage => typeof entry === 'object')
        : []
      const nextCursor = asString(record.get_updates_buf)
      const longPolling = asNumber(record.longpolling_timeout_ms)
      return {
        messages,
        cursor: nextCursor ?? params.cursor,
        ...(longPolling !== undefined ? { longPollingTimeoutMs: longPolling } : {})
      }
    } catch (error) {
      if (error instanceof WeixinApiError && error.kind === 'timeout') {
        return { messages: [], cursor: params.cursor }
      }
      throw error
    }
  }

  async sendTextMessage(params: {
    toUserId: string
    contextToken: string
    text: string
    clientId?: string
    runId?: string
    signal?: AbortSignal
  }): Promise<void> {
    const body = await this.transport.postJson(
      'sendMessage',
      '/ilink/bot/sendmessage',
      {
        msg: {
          from_user_id: '',
          to_user_id: params.toUserId,
          client_id: params.clientId ?? `orca-${randomBytes(8).toString('hex')}`,
          message_type: 2,
          message_state: 2,
          context_token: params.contextToken,
          item_list: [{ type: 1, text_item: { text: params.text } }],
          ...(params.runId ? { run_id: params.runId } : {})
        },
        base_info: this.baseInfo()
      },
      { signal: params.signal, timeoutMs: 30_000 }
    )
    const failure = weixinBusinessError(body)
    if (failure) {
      throw new WeixinApiError(
        failure.ret === 401 || failure.ret === 403 ? 'unauthorized' : 'business',
        'sendMessage',
        200,
        failure.message,
        failure.ret
      )
    }
  }

  /** Best effort: the protocol's own client only warns when these fail. */
  async notifyLifecycle(kind: 'start' | 'stop', signal?: AbortSignal): Promise<boolean> {
    const method = kind === 'start' ? 'notifyStart' : 'notifyStop'
    try {
      const body = await this.transport.postJson(
        method,
        kind === 'start' ? '/ilink/bot/msg/notifystart' : '/ilink/bot/msg/notifystop',
        { base_info: this.baseInfo() },
        { signal, timeoutMs: 10_000 }
      )
      return weixinBusinessError(body) === null
    } catch {
      return false
    }
  }
}
