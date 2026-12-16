// One WeCom AI bot's long connection, wrapped so the host sees states and frames, not SDK events.
// The SDK owns heartbeats, expiry and reconnect backoff; nothing here schedules a second backoff.
import { WSClient } from '@wecom/aibot-node-sdk'
import type { Logger, WsFrame } from '@wecom/aibot-node-sdk'
import {
  WECOM_WS_URL,
  type WeComConnectionState,
  type WeComFailureReason
} from '../../shared/connector-bot-wecom-contract'
import type { WeComEventFrame, WeComInboundFrame, WeComReplyBody } from './wecom-ws-types'

/** The SDK's own reconnect ceiling: after this many closes it stops, and so does our card. */
const DEFAULT_MAX_RECONNECT_ATTEMPTS = -1
/** Auth failures mean the Secret is wrong; a few tries, then the owner must fix it. */
const DEFAULT_MAX_AUTH_FAILURE_ATTEMPTS = 3
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000
const DEFAULT_RECONNECT_BASE_MS = 1_000
/** The platform's reply window after a callback: a placeholder must land inside it. */
export const WECOM_REPLY_WINDOW_MS = 5_000

export type WeComConnectionUpdate = {
  state: WeComConnectionState
  failureReason?: WeComFailureReason
  detail?: string
}

export type WeComWsClientOptions = {
  wecomBotId: string
  secret: string
  /** A private deployment's long-connection address; absent uses the official one. */
  wsUrl?: string
  onState: (update: WeComConnectionUpdate) => void
  onInbound: (frame: WeComInboundFrame) => void
  onEvent?: (frame: WeComEventFrame) => void
  reconnectBaseMs?: number
  heartbeatIntervalMs?: number
  /** -1 keeps retrying network closes forever, as a desktop app should. */
  maxReconnectAttempts?: number
  maxAuthFailureAttempts?: number
}

function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || !(key in value)) {
    return undefined
  }
  const record: Record<string, unknown> = { ...value }
  return record[key]
}

function asError(reason: unknown): Error {
  const errcode = fieldOf(reason, 'errcode')
  // The SDK rejects a refused reply with the ack frame itself; its message may echo our own content,
  // so only the platform's code is kept.
  return new Error(
    typeof errcode === 'number' ? `wecom_reply_failed:${errcode}` : 'wecom_reply_failed'
  )
}

function errorCode(reason: unknown): string {
  return String(fieldOf(reason, 'code') ?? '')
}

/** The SDK hands frames through as `any`; only the fields this connector reads are kept. */
function frameBody(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null ? { ...body } : {}
}

export class WeComWsClient {
  private readonly options: WeComWsClientOptions
  private client: WSClient | null = null
  private state: WeComConnectionState = 'disconnected'
  private failureReason: WeComFailureReason | undefined
  private takenOver = false
  private closed = false

  constructor(options: WeComWsClientOptions) {
    this.options = options
  }

  get connectionState(): WeComConnectionState {
    return this.state
  }

  get failure(): WeComFailureReason | undefined {
    return this.failureReason
  }

  /** True once another host subscribed this BotID; this client never fights for it again. */
  get replacedByAnotherHost(): boolean {
    return this.takenOver
  }

  connect(): void {
    if (this.closed || this.takenOver) {
      return
    }
    this.report('connecting')
    const client = new WSClient({
      botId: this.options.wecomBotId,
      secret: this.options.secret,
      wsUrl: this.options.wsUrl ?? WECOM_WS_URL,
      reconnectInterval: this.options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS,
      maxReconnectAttempts: this.options.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS,
      maxAuthFailureAttempts:
        this.options.maxAuthFailureAttempts ?? DEFAULT_MAX_AUTH_FAILURE_ATTEMPTS,
      heartbeatInterval: this.options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS,
      // The SDK's default logger writes every frame to the console; ours keeps the app's tags only.
      logger: quietLogger()
    })
    client.on('authenticated', () => {
      this.failureReason = undefined
      this.report('connected')
    })
    client.on('reconnecting', () => {
      if (this.takenOver) {
        return
      }
      this.report('reconnecting', this.failureReason)
    })
    client.on('disconnected', () => {
      // A takeover already reported closed the socket; a late close must not offer a reconnect.
      if (this.takenOver || this.closed) {
        return
      }
      this.report('reconnecting', this.failureReason)
    })
    client.on('error', (error: Error) => {
      this.handleError(error)
    })
    client.on('message', (frame: WsFrame) => {
      const reqId = frame.headers?.req_id
      if (!reqId || !frame.body) {
        return
      }
      this.options.onInbound({ reqId, body: frameBody(frame.body) })
    })
    client.on('event', (frame: WsFrame) => {
      const reqId = frame.headers?.req_id
      if (!reqId || !frame.body) {
        return
      }
      this.options.onEvent?.({ reqId, body: frameBody(frame.body) })
    })
    client.on('event.disconnected_event', () => {
      // Another host subscribed the same BotID: the platform closed ours and will keep doing so.
      this.takenOver = true
      this.report('taken_over', 'takeover')
    })
    this.client = client
    client.connect()
  }

  /** Stops this connection for good; the host builds a new client to reconnect. */
  close(): void {
    this.closed = true
    const client = this.client
    this.client = null
    if (this.state !== 'taken_over') {
      this.report('disconnected')
    }
    try {
      client?.disconnect()
    } catch {
      // A socket the platform already closed needs no goodbye.
    }
  }

  async post(chatId: string, content: string): Promise<void> {
    const client = this.client
    if (!client || this.state !== 'connected') {
      throw new Error('wecom_not_connected')
    }
    try {
      await client.sendMessage(chatId, { msgtype: 'markdown', markdown: { content } })
    } catch {
      throw new Error(this.state === 'connected' ? 'wecom_post_failed' : 'wecom_not_connected')
    }
  }

  /** Answers the callback whose `req_id` this is; only a platform ack resolves. */
  async reply(reqId: string, body: WeComReplyBody): Promise<void> {
    const client = this.client
    if (!client || this.state !== 'connected') {
      throw new Error('wecom_not_connected')
    }
    try {
      await client.reply({ headers: { req_id: reqId } }, body)
    } catch (error: unknown) {
      if (this.state !== 'connected') {
        throw new Error('wecom_not_connected')
      }
      throw asError(error)
    }
  }

  private handleError(error: Error): void {
    const code = errorCode(error)
    if (code === 'WS_AUTH_FAILURE_EXHAUSTED') {
      this.report('failed', 'auth_error', error.message)
      return
    }
    if (code === 'WS_RECONNECT_EXHAUSTED') {
      this.report('failed', 'network', error.message)
      return
    }
    if (error.message.startsWith('Authentication failed')) {
      // The SDK retries this one itself; only its exhaustion is final.
      this.failureReason = 'auth_error'
      this.report('reconnecting', 'auth_error', error.message)
      return
    }
    this.report(
      this.state === 'connected' ? 'connected' : 'reconnecting',
      this.failureReason,
      error.message
    )
  }

  private report(
    state: WeComConnectionState,
    failureReason?: WeComFailureReason,
    detail?: string
  ): void {
    if (this.state === state && this.failureReason === failureReason && !detail) {
      return
    }
    this.state = state
    // A retried auth failure keeps saying why: the card must not read "Reconnecting" with no cause.
    this.failureReason = failureReason
    this.options.onState({
      state,
      ...(this.failureReason ? { failureReason: this.failureReason } : {}),
      ...(detail ? { detail } : {})
    })
  }
}

/** The SDK logs frames, URLs and handshakes at info; the app only wants the failures it tags. */
function quietLogger(): Logger {
  const quiet = (): void => undefined
  return {
    debug: quiet,
    info: quiet,
    // A close that the SDK retries is normal life for a laptop; only refusals are worth a line.
    warn: quiet,
    error: (message: string) => console.warn('[wecom]', message)
  }
}
