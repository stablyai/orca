import { randomUUID } from 'node:crypto'
import WebSocket, { type RawData } from 'ws'
import {
  WECOM_DEFAULT_WS_URL,
  isAllowedWeComWsUrl,
  type WeComConnectionState
} from '#shared/connector-bot-wecom-contract'
import { createRoutedWebSocketAgentSelector } from '../network/websocket-proxy-route'
import {
  WECOM_WS_CMD,
  type WeComRespondBody,
  type WeComSendBody,
  type WeComWsFrame
} from './wecom-protocol'
import { downloadWeComFile, uploadWeComMedia } from './wecom-transport-media'
import { dispatchWeComCallbackFrame } from './wecom-transport-frames'
import {
  WeComApiError,
  type WeComTransport,
  type WeComTransportCallbacks,
  type WeComTransportFactory,
  type WeComTransportOptions
} from './wecom-transport'

const MAX_REQ_QUEUE = 200
const AUTH_TIMEOUT_MS = 15_000
const AUTH_RETRY_FLOOR_MS = 10_000
const noop = (): void => undefined

type QueueItem = {
  frame: WeComWsFrame
  resolve: (body: Record<string, unknown>) => void
  reject: (err: Error) => void
}

type PendingItem = QueueItem & {
  timer: ReturnType<typeof setTimeout>
}

function terminateSafe(ws: WebSocket): void {
  ws.on('error', noop)
  try {
    ws.terminate()
  } catch {
    // already closed
  }
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.name : 'Error'
}

export class WeComTransportClient implements WeComTransport {
  private readonly wsUrl: string
  private readonly heartbeatIntervalMs: number
  private readonly replyAckTimeoutMs: number
  private readonly reconnectBaseDelayMs: number
  private readonly reconnectMaxDelayMs: number
  private readonly wsAgentFor = createRoutedWebSocketAgentSelector()

  private currentState: WeComConnectionState = 'disconnected'
  private socket: WebSocket | null = null
  private generation = 0
  private running = false
  private manualClose = false
  private paused = false
  private authenticated = false
  private hasConnected = false
  private reconnectAttempt = 0
  private lastAuthError: string | undefined

  private heartbeatTimer: ReturnType<typeof setTimeout> | undefined
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private authTimer: ReturnType<typeof setTimeout> | undefined
  private lastInboundAt = 0
  private lastPingSentAt = 0

  private readonly pendingAcks = new Map<string, PendingItem>()
  private readonly queues = new Map<string, QueueItem[]>()

  constructor(
    private readonly options: WeComTransportOptions,
    private readonly callbacks: WeComTransportCallbacks
  ) {
    this.wsUrl = options.wsUrl || WECOM_DEFAULT_WS_URL
    if (!isAllowedWeComWsUrl(this.wsUrl)) {
      throw new Error('wecom_insecure_ws_url')
    }
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30_000
    this.replyAckTimeoutMs = options.replyAckTimeoutMs ?? 10_000
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? 1_000
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? 30_000
  }

  get state(): WeComConnectionState {
    return this.currentState
  }

  connect(): void {
    if (this.running) {
      return
    }
    this.running = true
    this.manualClose = false
    this.paused = false
    this.openSocket()
  }

  disconnect(): void {
    this.running = false
    this.manualClose = true
    this.paused = false
    this.authenticated = false
    this.generation += 1
    this.clearTimers()
    this.rejectAllRequests(new Error('WeCom transport disconnected'))
    this.dropSocket()
    this.setState('disconnected')
  }

  reconnectNow(): void {
    this.running = true
    this.manualClose = false
    this.paused = false
    this.authenticated = false
    this.reconnectAttempt = 0
    this.generation += 1
    this.clearTimers()
    this.rejectInFlight(new Error('WeCom transport reconnecting'))
    this.dropSocket()
    this.openSocket()
  }

  respondMsg(callbackReqId: string, body: WeComRespondBody): Promise<void> {
    return this.enqueue(callbackReqId, {
      cmd: WECOM_WS_CMD.RESPOND_MSG,
      headers: { req_id: callbackReqId },
      body
    }).then(() => undefined)
  }

  sendMsg(chatid: string, chatType: 1 | 2, body: WeComSendBody): Promise<void> {
    const reqId = `aibot_send_msg_${randomUUID()}`
    return this.enqueue(reqId, {
      cmd: WECOM_WS_CMD.SEND_MSG,
      headers: { req_id: reqId },
      body: { chatid, chat_type: chatType, ...body }
    }).then(() => undefined)
  }

  async uploadMedia(
    data: Buffer,
    type: 'image' | 'file' | 'voice' | 'video',
    filename: string
  ): Promise<string> {
    return uploadWeComMedia(
      (cmd, body) => this.sendTracked(cmd, body),
      data,
      type,
      filename,
      () => this.manualClose
    )
  }

  async downloadFile(
    url: string,
    aesKey: string,
    opts?: { signal?: AbortSignal; maxBytes?: number }
  ): Promise<Buffer> {
    return downloadWeComFile(url, aesKey, opts)
  }

  private sendTracked(
    cmd: string,
    body: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    const reqId = `${cmd}_${randomUUID()}`
    return this.enqueue(reqId, { cmd, headers: { req_id: reqId }, body })
  }

  private enqueue(key: string, frame: WeComWsFrame): Promise<Record<string, unknown>> {
    if (!this.running || this.paused) {
      return Promise.reject(new Error('WeCom transport is not connected'))
    }
    let list = this.queues.get(key)
    if (!list) {
      list = []
      this.queues.set(key, list)
    }
    const inFlight = this.pendingAcks.has(key) ? 1 : 0
    if (list.length + inFlight >= MAX_REQ_QUEUE) {
      return Promise.reject(new Error(`WeCom request queue overflow for ${key}`))
    }
    const { promise, resolve, reject } = Promise.withResolvers<Record<string, unknown>>()
    list.push({ frame, resolve, reject })
    this.drainQueue(key)
    return promise
  }

  private drainQueue(key: string): void {
    if (
      !this.authenticated ||
      !this.socket ||
      this.socket.readyState !== WebSocket.OPEN ||
      this.pendingAcks.has(key)
    ) {
      return
    }
    const list = this.queues.get(key)
    const item = list?.shift()
    if (!item) {
      this.queues.delete(key)
      return
    }
    const socket = this.socket
    const pending: PendingItem = {
      ...item,
      timer: setTimeout(() => this.onAckTimeout(key, pending), this.replyAckTimeoutMs)
    }
    this.pendingAcks.set(key, pending)
    socket.send(JSON.stringify(item.frame), (err) => {
      if (!err || this.pendingAcks.get(key) !== pending) {
        return
      }
      this.pendingAcks.delete(key)
      clearTimeout(pending.timer)
      pending.reject(new Error(`WeCom socket send failed: ${errMessage(err)}`))
      this.drainQueue(key)
    })
  }

  private onAckTimeout(key: string, pending: PendingItem): void {
    if (this.pendingAcks.get(key) !== pending) {
      return
    }
    this.pendingAcks.delete(key)
    pending.reject(new WeComApiError(`WeCom request timed out after ${this.replyAckTimeoutMs}ms`))
    // Replies carry only req_id (no sequence number): after a timeout a late ack could falsely
    // resolve a later frame on the same req_id, so drop the rest of this req_id's queue.
    const queued = this.queues.get(key)
    if (queued) {
      this.queues.delete(key)
      const err = new WeComApiError(`WeCom reply queue aborted after ack timeout for req_id ${key}`)
      for (const item of queued.splice(0)) {
        item.reject(err)
      }
    }
  }

  private openSocket(): void {
    if (!this.running || this.paused) {
      return
    }
    this.authenticated = false
    this.clearConnectionTimers()
    this.dropSocket()
    const gen = ++this.generation
    this.setState(this.hasConnected || this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting')

    let ws: WebSocket
    try {
      ws = new WebSocket(this.wsUrl, {
        agent: this.wsAgentFor(this.wsUrl),
        perMessageDeflate: false,
        maxPayload: 16 * 1024 * 1024,
        handshakeTimeout: 15_000
      })
    } catch (err) {
      this.scheduleReconnect(false)
      console.warn('[wecom-ws] failed to create WebSocket', errMessage(err))
      return
    }
    this.socket = ws

    ws.on('open', () => {
      if (!this.isActive(ws, gen)) {
        return
      }
      const reqId = `${WECOM_WS_CMD.SUBSCRIBE}_${randomUUID()}`
      ws.send(
        JSON.stringify({
          cmd: WECOM_WS_CMD.SUBSCRIBE,
          headers: { req_id: reqId },
          body: { bot_id: this.options.botId, secret: this.options.secret }
        }),
        noop
      )
      this.authTimer = setTimeout(() => {
        if (this.isActive(ws, gen) && !this.authenticated) {
          console.warn('[wecom-ws] subscribe ack timed out')
          terminateSafe(ws)
        }
      }, AUTH_TIMEOUT_MS)
    })

    ws.on('message', (raw: RawData) => {
      if (this.isActive(ws, gen)) {
        this.handleMessage(raw)
      }
    })

    ws.on('error', (err) => {
      // Keep an error sink so terminate/close never raises uncaught errors; message text may carry URL.
      if (this.isActive(ws, gen)) {
        this.lastAuthError = errMessage(err)
      }
    })

    ws.on('close', () => {
      if (this.socket !== ws || gen !== this.generation) {
        return
      }
      this.socket = null
      this.authenticated = false
      this.clearConnectionTimers()
      if (!this.running || this.manualClose || this.paused) {
        return
      }
      this.rejectInFlight(new Error('WeCom socket closed before ack'))
      this.scheduleReconnect(this.currentState === 'auth_error')
    })
  }

  private handleMessage(raw: RawData): void {
    const { frame } = dispatchWeComCallbackFrame(raw, this.callbacks, () => this.handleKicked())
    if (!frame) {
      return
    }
    // Any valid server frame proves the connection is alive (even if loopback ping acks lag under load).
    this.lastInboundAt = Date.now()

    const reqId = frame.headers?.req_id ?? ''
    if (frame.cmd) {
      return
    }

    const pending = this.pendingAcks.get(reqId)
    if (pending) {
      this.pendingAcks.delete(reqId)
      clearTimeout(pending.timer)
      if (frame.errcode === 0) {
        pending.resolve(frame.body ?? {})
      } else {
        pending.reject(
          new WeComApiError(
            `WeCom API error: errcode=${String(frame.errcode)} errmsg=${frame.errmsg ?? ''}`,
            frame.errcode,
            frame.errmsg
          )
        )
      }
      this.drainQueue(reqId)
      return
    }

    if (reqId.startsWith(WECOM_WS_CMD.SUBSCRIBE)) {
      clearTimeout(this.authTimer)
      this.authTimer = undefined
      if (frame.errcode === 0) {
        this.reconnectAttempt = 0
        this.lastAuthError = undefined
        this.authenticated = true
        this.hasConnected = true
        this.setState('connected')
        this.startHeartbeat()
        this.safeCall(this.callbacks.onReady)
        for (const key of this.queues.keys()) {
          this.drainQueue(key)
        }
      } else {
        const errmsg = frame.errmsg ?? ''
        this.lastAuthError = `errcode=${String(frame.errcode)} ${errmsg}`
        console.warn('[wecom-ws] subscribe failed', frame.errcode, errmsg)
        this.setState('auth_error', this.lastAuthError)
        this.safeCall(this.callbacks.onAuthError, frame.errcode, errmsg)
        if (this.socket) {
          terminateSafe(this.socket)
        }
      }
      return
    }

    if (reqId.startsWith('ping') && frame.errcode !== 0) {
      console.warn('[wecom-ws] ping ack non-zero errcode', frame.errcode)
    }
  }

  private handleKicked(): void {
    this.paused = true
    this.authenticated = false
    this.clearTimers()
    this.rejectAllRequests(new Error('WeCom connection paused by peer'))
    this.safeCall(this.callbacks.onKickedByPeer)
    this.setState('paused')
    if (this.socket) {
      terminateSafe(this.socket)
      this.socket = null
    }
  }

  private startHeartbeat(): void {
    clearTimeout(this.heartbeatTimer)
    this.lastInboundAt = Date.now()
    const tick = (): void => {
      const ws = this.socket
      if (!ws || !this.authenticated || !this.running || ws.readyState !== WebSocket.OPEN) {
        return
      }
      const now = Date.now()
      const silenceLimitMs = this.heartbeatIntervalMs * 3
      if (this.lastPingSentAt > 0 && now - this.lastInboundAt >= silenceLimitMs) {
        console.warn('[wecom-ws] heartbeat timed out without server frames, terminating socket')
        terminateSafe(ws)
        return
      }
      const reqId = `ping_${randomUUID()}`
      ws.send(JSON.stringify({ cmd: WECOM_WS_CMD.HEARTBEAT, headers: { req_id: reqId } }), noop)
      this.lastPingSentAt = now
      this.armHeartbeat(tick)
    }
    this.armHeartbeat(tick)
  }

  private armHeartbeat(tick: () => void): void {
    this.heartbeatTimer = setTimeout(tick, this.heartbeatIntervalMs)
  }

  private scheduleReconnect(authFailed: boolean): void {
    if (!this.running || this.manualClose || this.paused) {
      return
    }
    const base = this.reconnectBaseDelayMs * 2 ** Math.min(this.reconnectAttempt, 10)
    let delay = Math.min(this.reconnectMaxDelayMs, base)
    this.reconnectAttempt += 1
    if (authFailed) {
      delay = Math.max(delay, AUTH_RETRY_FLOOR_MS)
    }
    if (this.currentState !== 'auth_error') {
      this.setState('reconnecting', this.lastAuthError)
    }
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      this.openSocket()
    }, delay)
  }

  private isActive(ws: WebSocket, gen: number): boolean {
    return this.running && !this.paused && gen === this.generation && this.socket === ws
  }

  private dropSocket(): void {
    const ws = this.socket
    this.socket = null
    if (ws) {
      terminateSafe(ws)
    }
  }

  private clearConnectionTimers(): void {
    clearTimeout(this.heartbeatTimer)
    clearTimeout(this.authTimer)
    this.heartbeatTimer = undefined
    this.authTimer = undefined
    this.lastPingSentAt = 0
  }

  private clearTimers(): void {
    this.clearConnectionTimers()
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
  }

  private rejectInFlight(err: Error): void {
    for (const pending of this.pendingAcks.values()) {
      clearTimeout(pending.timer)
      pending.reject(err)
    }
    this.pendingAcks.clear()
  }

  private rejectAllRequests(err: Error): void {
    this.rejectInFlight(err)
    for (const list of this.queues.values()) {
      for (const item of list.splice(0)) {
        item.reject(err)
      }
    }
    this.queues.clear()
  }

  private setState(state: WeComConnectionState, lastError?: string): void {
    const changed = this.currentState !== state
    this.currentState = state
    if (changed || lastError !== undefined) {
      this.safeCall(this.callbacks.onStateChange, state, lastError)
    }
  }

  private safeCall<T extends unknown[]>(fn: ((...args: T) => void) | undefined, ...args: T): void {
    try {
      fn?.(...args)
    } catch (err) {
      console.warn('[wecom-ws] lifecycle callback threw', errMessage(err))
    }
  }
}

export const createWeComTransport: WeComTransportFactory = (options, callbacks) =>
  new WeComTransportClient(options, callbacks)
