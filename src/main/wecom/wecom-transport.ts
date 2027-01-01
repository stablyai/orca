// Contract between WeComHostService (core) and the WebSocket transport.
import type { WeComConnectionState } from '#shared/connector-bot-wecom-contract'
import type {
  WeComEventBody,
  WeComInboundMessage,
  WeComRespondBody,
  WeComSendBody
} from './wecom-protocol'

export type WeComTransportCallbacks = {
  /** Fired once per authenticated session (after aibot_subscribe ack errcode===0). */
  onReady: () => void
  onMessage: (body: WeComInboundMessage, callbackReqId: string) => void
  onEvent: (body: WeComEventBody, callbackReqId: string) => void
  /** disconnected_event from server: a newer connection took over. Transport MUST stop reconnecting
   *  immediately and surface state 'paused' (avoid two hosts kicking each other forever). */
  onKickedByPeer: () => void
  onStateChange: (state: WeComConnectionState, lastError?: string) => void
  onAuthError: (errcode: number | undefined, errmsg: string) => void
}

export type WeComTransportOptions = {
  botId: string // WeCom 智能机器人 BotID
  secret: string
  wsUrl: string
  heartbeatIntervalMs?: number // default 30_000
  replyAckTimeoutMs?: number // default 10_000
  reconnectBaseDelayMs?: number // default 1_000, exponential to max 30_000
  reconnectMaxDelayMs?: number
  kickedReconnectDelayMs?: number // cooldown before re-trying after kicked, default 60_000
}

export type WeComTransport = {
  readonly state: WeComConnectionState
  /** Connects and authenticates; idempotent while running. Returns immediately (does not await auth). */
  connect(): void
  /** Stops heartbeat, reconnect timers, closes socket and rejects all pending acks. */
  disconnect(): void
  /** Clears 'paused' (kicked) latch and reconnects (used by manual retry / reconnect RPC). */
  reconnectNow(): void

  /** aibot_respond_msg, 透传回调 req_id. Stream frames for one message MUST go in call order. */
  respondMsg(callbackReqId: string, body: WeComRespondBody): Promise<void>
  /** aibot_send_msg active push with fresh req_id. */
  sendMsg(chatid: string, chatType: 1 | 2, body: WeComSendBody): Promise<void>
  /** Three-step chunked upload (init → chunk → finish); returns media_id. */
  uploadMedia(
    data: Buffer,
    type: 'image' | 'file' | 'voice' | 'video',
    filename: string
  ): Promise<string>
  /** Downloads url and decrypts AES-256-CBC (IV = key[0..16], PKCS#7 padded to 32 bytes). */
  downloadFile(
    url: string,
    aesKey: string,
    opts?: { signal?: AbortSignal; maxBytes?: number }
  ): Promise<Buffer>
}

export type WeComTransportFactory = (
  options: WeComTransportOptions,
  callbacks: WeComTransportCallbacks
) => WeComTransport

export class WeComApiError extends Error {
  constructor(
    message: string,
    readonly errcode?: number,
    readonly errmsg?: string
  ) {
    super(message)
    this.name = 'WeComApiError'
  }
}
