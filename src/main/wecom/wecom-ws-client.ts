// One WeCom long connection: subscribe, 30 s ping with a missed-pong watchdog, reconnect with backoff.
// Uses `ws` through Orca's proxy-aware route: Node's built-in WebSocket cannot open WeCom's server.
import { randomUUID } from 'node:crypto'
import WebSocket, { type RawData } from 'ws'
import {
  WECOM_LIMITS,
  decodeWecomCallback,
  encodeWecomFrame,
  isWecomAck,
  isWecomDisconnectedEvent,
  parseWecomFrame,
  type WeComNumberLimits,
  WECOM_MSG_COMMAND,
  WECOM_SEND_COMMAND,
  type WeComFrame,
  type WeComInboundMessage,
  type WeComWsState
} from '#shared/connector-bot-wecom-contract'
import { createRoutedWebSocketAgentSelector } from '../network/websocket-proxy-route'

export type WeComWsStop =
  | { reason: 'auth_error'; errcode: number; errmsg: string }
  | { reason: 'unreachable'; detail: string }
  | { reason: 'replaced' }

export type WeComWsClientOptions = {
  wecomBotId: string
  secret: string
  url: string
  /** Test hooks: a small clock for the keepalive and handshake limits. */
  limits?: Partial<
    Pick<
      WeComNumberLimits,
      'handshakeTimeoutMs' | 'pingIntervalMs' | 'maxMissedPongs' | 'replyAckTimeoutMs'
    >
  >
  onState?: (state: WeComWsState, detail?: string) => void
  /** Called off the socket's event loop turn, so the frame is never held up by the handler. */
  onMessage: (message: WeComInboundMessage) => void
  /** The client stopped for good; it will not reconnect on its own. */
  onStopped?: (stop: WeComWsStop) => void
}

type AckWaiter = {
  resolve: (frame: WeComFrame & { errcode: number }) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const noopErrorSink = (): void => undefined

export class WeComWsClient {
  private readonly limits: Pick<
    WeComNumberLimits,
    'handshakeTimeoutMs' | 'pingIntervalMs' | 'maxMissedPongs' | 'replyAckTimeoutMs'
  >
  private readonly wsAgentFor = createRoutedWebSocketAgentSelector()
  private readonly acks = new Map<string, AckWaiter>()
  /** Replies to one callback go out one at a time, each after the ack of the one before. */
  private readonly replyChains = new Map<string, Promise<unknown>>()
  /** Callbacks whose frame timed out: a late ack must never confirm a later frame. */
  private readonly invalidCallbacks = new Set<string>()
  private socket: WebSocket | null = null
  private pingTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private missedPongs = 0
  private generation = 0
  private closed = false
  private ready = false
  private everConnected = false

  constructor(private readonly opts: WeComWsClientOptions) {
    this.limits = { ...WECOM_LIMITS, ...opts.limits }
  }

  get isConnected(): boolean {
    return this.ready
  }

  /** Resolves once WeCom accepted the subscribe, or the client gave up reaching it. */
  start(): Promise<void> {
    this.closed = false
    this.invalidCallbacks.clear()
    return this.connectLoop(++this.generation, true)
  }

  close(): void {
    this.closed = true
    this.generation += 1
    this.clearTimers()
    this.rejectAcks(new Error('wecom_closed'))
    this.dropSocket()
    this.ready = false
    this.invalidCallbacks.clear()
  }

  /** Replies to the callback `reqId`; frames for one callback are sent one at a time. */
  reply(reqId: string, body: unknown): Promise<WeComFrame & { errcode: number }> {
    return this.serialized(reqId, () =>
      // Recheck at execution time: a reply queued behind a timed-out frame must not be sent.
      this.invalidCallbacks.has(reqId)
        ? Promise.reject(new Error('wecom_callback_invalid'))
        : this.request(WECOM_MSG_COMMAND, reqId, body)
    )
  }

  /** A proactive message, which needs no callback; WeCom takes it for a day after the chat's last message. */
  send(body: unknown): Promise<WeComFrame & { errcode: number }> {
    return this.command(WECOM_SEND_COMMAND, body)
  }

  /** Any command with its own ack, e.g. a media upload step (document 101838). */
  command(cmd: string, body: unknown): Promise<WeComFrame & { errcode: number }> {
    return this.request(cmd, `${cmd}:${randomUUID()}`, body)
  }

  private serialized<T>(reqId: string, send: () => Promise<T>): Promise<T> {
    const run = (this.replyChains.get(reqId) ?? Promise.resolve()).then(send, send)
    const chain = run.then(
      () => undefined,
      () => undefined
    )
    this.replyChains.set(reqId, chain)
    void chain.then(() => {
      if (this.replyChains.get(reqId) === chain) {
        this.replyChains.delete(reqId)
      }
    })
    return run
  }

  private request(
    cmd: string,
    reqId: string,
    body: unknown
  ): Promise<WeComFrame & { errcode: number }> {
    const socket = this.socket
    if (this.closed || !socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('wecom_disconnected'))
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.acks.delete(reqId)
        if (this.replyChains.has(reqId)) {
          this.invalidCallbacks.add(reqId)
        }
        reject(new Error('wecom_ack_timeout'))
      }, this.limits.replyAckTimeoutMs)
      timer.unref?.()
      this.acks.set(reqId, {
        resolve,
        reject,
        timer
      })
      try {
        socket.send(encodeWecomFrame(cmd, reqId, body), noopErrorSink)
      } catch (error) {
        clearTimeout(timer)
        this.acks.delete(reqId)
        reject(error instanceof Error ? error : new Error('wecom_send_failed'))
      }
    })
  }

  private settleAck(frame: WeComFrame & { errcode: number }): void {
    if (this.invalidCallbacks.has(frame.headers.req_id)) {
      return
    }
    const waiter = this.acks.get(frame.headers.req_id)
    if (!waiter) {
      return
    }
    clearTimeout(waiter.timer)
    this.acks.delete(frame.headers.req_id)
    if (frame.headers.req_id.startsWith('ping:')) {
      this.missedPongs = 0
    }
    waiter.resolve(frame)
  }

  private rejectAcks(error: Error): void {
    for (const waiter of this.acks.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
    }
    this.acks.clear()
  }

  private clearTimers(): void {
    clearTimeout(this.pingTimer ?? undefined)
    clearTimeout(this.reconnectTimer ?? undefined)
    this.pingTimer = null
    this.reconnectTimer = null
  }

  private dropSocket(): void {
    if (this.socket) {
      const socket = this.socket
      this.socket = null
      socket.removeAllListeners()
      socket.on('error', noopErrorSink)
      try {
        socket.terminate()
      } catch {}
    }
    this.rejectAcks(new Error('wecom_disconnected'))
  }

  private isActive(socket: WebSocket, gen: number): boolean {
    return !this.closed && gen === this.generation && this.socket === socket
  }

  private openSocket(gen: number): Promise<WebSocket | null> {
    return new Promise((resolve) => {
      let socket: WebSocket
      try {
        socket = new WebSocket(this.opts.url, {
          agent: this.wsAgentFor(this.opts.url),
          perMessageDeflate: false,
          maxPayload: 4 * 1024 * 1024,
          handshakeTimeout: this.limits.handshakeTimeoutMs
        })
      } catch {
        resolve(null)
        return
      }
      let settled = false
      const finish = (opened: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        socket.off('open', onOpen)
        socket.off('error', onFail)
        socket.off('close', onFail)
        if (!opened || this.closed || gen !== this.generation) {
          socket.on('error', noopErrorSink)
          try {
            socket.terminate()
          } catch {}
          resolve(null)
          return
        }
        this.socket = socket
        this.attach(socket, gen)
        resolve(socket)
      }
      const onOpen = (): void => finish(true)
      const onFail = (): void => finish(false)
      socket.once('open', onOpen)
      socket.once('error', onFail)
      socket.once('close', onFail)
    })
  }

  private async connectLoop(gen: number, isStart: boolean): Promise<void> {
    this.clearTimers()
    this.dropSocket()
    this.ready = false
    // A lost socket is no longer connected, even while the next handshake keeps failing.
    if (!isStart && this.everConnected) {
      this.opts.onState?.('reconnecting')
    }
    for (let attempt = 0; !this.closed && gen === this.generation; attempt += 1) {
      if (attempt > 0) {
        const kept = await this.wait(WECOM_LIMITS.reconnectBaseMs * 2 ** (attempt - 1), gen)
        if (!kept) {
          return
        }
      }
      const socket = await this.openSocket(gen)
      if (!socket || !this.isActive(socket, gen)) {
        // The first attempt of a start is the setup's answer; later ones keep trying.
        if (isStart && attempt === 0) {
          this.stop({ reason: 'unreachable', detail: 'handshake_failed' })
          return
        }
        continue
      }
      if (!this.everConnected) {
        this.opts.onState?.('connecting')
      }
      const subscribed = await this.subscribe(socket, gen)
      if (!this.isActive(socket, gen) || this.closed) {
        return
      }
      if (subscribed.kind === 'stopped') {
        this.dropSocket()
        this.stop(subscribed.stop)
        return
      }
      this.everConnected = true
      this.ready = true
      this.missedPongs = 0
      this.opts.onState?.('connected')
      this.pingLoop(socket, gen)
      return
    }
  }

  private async subscribe(
    socket: WebSocket,
    gen: number
  ): Promise<{ kind: 'ready' } | { kind: 'stopped'; stop: WeComWsStop }> {
    const reqId = `subscribe:${randomUUID()}`
    const ack = new Promise<WeComFrame & { errcode: number }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.acks.delete(reqId)
        reject(new Error('wecom_ack_timeout'))
      }, this.limits.replyAckTimeoutMs)
      timer.unref?.()
      this.acks.set(reqId, { resolve, reject, timer })
    })
    socket.send(
      encodeWecomFrame('aibot_subscribe', reqId, {
        bot_id: this.opts.wecomBotId,
        secret: this.opts.secret
      }),
      noopErrorSink
    )
    try {
      const frame = await ack
      if (frame.errcode !== 0) {
        // The error text is WeCom's own; it names the bad field, never the Secret.
        return {
          kind: 'stopped',
          stop: { reason: 'auth_error', errcode: frame.errcode, errmsg: frame.errmsg ?? '' }
        }
      }
      return { kind: 'ready' }
    } catch {
      if (this.isActive(socket, gen) && !this.closed) {
        return { kind: 'stopped', stop: { reason: 'unreachable', detail: 'subscribe_timeout' } }
      }
      return { kind: 'stopped', stop: { reason: 'unreachable', detail: 'closed' } }
    } finally {
      this.acks.delete(reqId)
    }
  }

  private pingLoop(socket: WebSocket, gen: number): void {
    if (!this.isActive(socket, gen)) {
      return
    }
    if (socket.readyState === WebSocket.OPEN) {
      this.missedPongs += 1
      if (this.missedPongs > this.limits.maxMissedPongs) {
        socket.terminate()
        return
      }
      void this.request('ping', `ping:${randomUUID()}`, undefined).catch(() => undefined)
    }
    this.pingTimer = setTimeout(() => this.pingLoop(socket, gen), this.limits.pingIntervalMs)
    this.pingTimer.unref?.()
  }

  private attach(socket: WebSocket, gen: number): void {
    socket.on('message', (raw: RawData) => {
      if (!this.isActive(socket, gen)) {
        return
      }
      const frame = parseWecomFrame(raw.toString())
      if (!frame) {
        return
      }
      if (isWecomAck(frame)) {
        this.settleAck(frame)
        return
      }
      if (isWecomDisconnectedEvent(frame)) {
        this.dropSocket()
        this.stop({ reason: 'replaced' })
        return
      }
      const message = decodeWecomCallback(frame)
      if (message) {
        queueMicrotask(() => {
          try {
            this.opts.onMessage(message)
          } catch (error) {
            console.warn(
              '[wecom-ws] inbound message handler error',
              error instanceof Error ? error.name : ''
            )
          }
        })
      }
    })
    socket.on('error', noopErrorSink)
    socket.on('close', () => {
      if (this.isActive(socket, gen)) {
        void this.connectLoop(++this.generation, false)
      }
    })
  }

  private stop(stop: WeComWsStop): void {
    this.closed = true
    this.ready = false
    this.clearTimers()
    this.opts.onStopped?.(stop)
  }

  /** True when the delay passed and the client is still the current one. */
  private wait(ms: number, gen: number): Promise<boolean> {
    const delay = Math.min(WECOM_LIMITS.reconnectMaxMs, ms)
    return new Promise((resolve) => {
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null
        resolve(!this.closed && gen === this.generation)
      }, delay)
      this.reconnectTimer.unref?.()
    })
  }
}
