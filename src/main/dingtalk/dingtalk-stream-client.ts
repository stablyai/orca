/**
 * Minimal DingTalk Stream mode client over `ws` + Orca's proxy-aware network stack (no vendor SDK).
 * Protocol (DingTalk-Real-AI/dingtalk-channel-sdk-nodejs SPEC §2, official dingtalk-stream SDK):
 * POST /v1.0/gateway/connections/open -> {endpoint, ticket}; dial `${endpoint}?ticket=<urlencoded>`.
 * JSON text frames; every frame is ACKed exactly once and first, because the gateway re-delivers an
 * unacked frame after ~2s under a new headers.messageId. SYSTEM/ping echoes data; SYSTEM/disconnect
 * is a load-balancer switch, so reconnect at once.
 */
import WebSocket, { type RawData } from 'ws'
import { createRoutedWebSocketAgentSelector } from '../network/websocket-proxy-route'
import {
  ackFrame,
  openDingTalkStream,
  parseStreamFrame,
  type DingTalkStreamFrame
} from './dingtalk-stream-frames'

export { ackFrame, parseStreamFrame, type DingTalkStreamFrame } from './dingtalk-stream-frames'

export { DINGTALK_TOPIC_BOT_MESSAGE } from './dingtalk-stream-frames'
const DEFAULT_IDLE_MS = 30_000
const DEFAULT_PONG_TIMEOUT_MS = 10_000
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000
const BACKOFF_BASE_MS = 1_000
const BACKOFF_MAX_MS = 30_000

export type DingTalkStreamErrorInfo = { authRejected: boolean }

export type DingTalkStreamClientOptions = {
  clientId: string
  clientSecret: string
  baseUrl?: string
  fetchImpl?: typeof fetch
  idleMs?: number
  pongTimeoutMs?: number
  handshakeTimeoutMs?: number
  backoffBaseMs?: number
  onReady?: () => void
  onReconnecting?: () => void
  /** A refusal that will not fix itself (rejected credentials, a 4xx); the loop stops. */
  onError?: (error: Error, info: DingTalkStreamErrorInfo) => void
  onCallback?: (frame: DingTalkStreamFrame) => void
}

const noop = (): void => undefined
function terminateSafe(ws: WebSocket): void {
  ws.on('error', noop)
  try {
    ws.terminate()
  } catch {}
}

export class DingTalkStreamClient {
  private readonly wsAgentFor = createRoutedWebSocketAgentSelector()
  private readonly opts: DingTalkStreamClientOptions
  private socket: WebSocket | null = null
  private generation = 0
  private closed = true
  private attempt = 0
  private everConnected = false
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private pongTimer: ReturnType<typeof setTimeout> | null = null

  constructor(opts: DingTalkStreamClientOptions) {
    this.opts = opts
  }

  start(): void {
    // A restart must never leave the previous socket open: the gateway would split messages across both.
    this.clearTimers()
    this.dropSocket()
    this.closed = false
    void this.connect(++this.generation)
  }

  close(): void {
    this.closed = true
    this.generation += 1
    this.clearTimers()
    this.dropSocket()
  }

  private clearTimers(): void {
    for (const timer of [this.reconnectTimer, this.idleTimer, this.pongTimer]) {
      if (timer) {
        clearTimeout(timer)
      }
    }
    this.reconnectTimer = this.idleTimer = this.pongTimer = null
  }

  private dropSocket(): void {
    const socket = this.socket
    this.socket = null
    if (socket) {
      socket.removeAllListeners()
      terminateSafe(socket)
    }
  }

  private safe(fn: (() => void) | undefined): void {
    try {
      fn?.()
    } catch (error) {
      console.warn(
        '[dingtalk-stream] lifecycle callback failed',
        error instanceof Error ? error.name : ''
      )
    }
  }

  private send(ws: WebSocket, payload: string, done?: () => void): void {
    try {
      ws.send(payload, done ? () => done() : undefined)
    } catch {
      // A socket closing under us: the close handler reconnects and the gateway re-delivers.
      done?.()
    }
  }

  private async connect(gen: number): Promise<void> {
    if (this.closed || gen !== this.generation) {
      return
    }
    this.clearTimers()
    this.dropSocket()
    const opened = await openDingTalkStream(this.opts)
    if (this.closed || gen !== this.generation) {
      return
    }
    if (!opened.ok) {
      if (opened.retryable) {
        this.scheduleReconnect(gen)
      } else {
        this.closed = true
        this.opts.onError?.(new Error(`Stream connection refused: ${opened.detail}`), {
          authRejected: opened.authRejected
        })
      }
      return
    }
    let ws: WebSocket
    try {
      ws = new WebSocket(opened.url, {
        agent: this.wsAgentFor(opened.url),
        handshakeTimeout: this.opts.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS
      })
    } catch {
      this.scheduleReconnect(gen)
      return
    }
    this.socket = ws
    const active = (): boolean => !this.closed && gen === this.generation && this.socket === ws
    ws.on('open', () => {
      if (!active()) {
        return
      }
      this.attempt = 0
      this.everConnected = true
      this.armIdle(ws, gen)
      this.safe(this.opts.onReady)
    })
    ws.on('pong', () => {
      if (active()) {
        this.armIdle(ws, gen)
      }
    })
    ws.on('message', (raw: RawData) => {
      if (active()) {
        this.armIdle(ws, gen)
        this.handleFrame(ws, gen, raw.toString())
      }
    })
    const lost = (): void => {
      if (active()) {
        this.socket = null
        terminateSafe(ws)
        this.scheduleReconnect(gen)
      }
    }
    ws.on('close', lost)
    ws.on('error', lost)
  }

  private handleFrame(ws: WebSocket, gen: number, raw: string): void {
    const frame = parseStreamFrame(raw)
    if (!frame) {
      return
    }
    const { messageId, topic } = frame.headers
    if (frame.type === 'SYSTEM' && topic === 'ping') {
      this.send(ws, ackFrame(messageId, frame.data))
      return
    }
    if (frame.type === 'SYSTEM' && topic === 'disconnect') {
      // Detach first so this socket's close never schedules a second reconnect, flush the ACK, then go.
      this.socket = null
      this.clearTimers()
      ws.removeAllListeners()
      ws.on('error', noop)
      this.send(ws, ackFrame(messageId), () => terminateSafe(ws))
      this.attempt = 0
      void this.connect(++this.generation)
      return
    }
    // ACK first and once: work happens after, so a long turn never makes the gateway re-deliver.
    this.send(ws, ackFrame(messageId))
    if (frame.type === 'CALLBACK') {
      try {
        this.opts.onCallback?.(frame)
      } catch (error) {
        console.warn(
          '[dingtalk-stream] callback handler failed',
          error instanceof Error ? error.name : ''
        )
      }
    }
  }

  private armIdle(ws: WebSocket, gen: number): void {
    if (this.pongTimer) {
      clearTimeout(this.pongTimer)
      this.pongTimer = null
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.closed || gen !== this.generation || this.socket !== ws) {
        return
      }
      try {
        ws.ping()
      } catch {}
      this.pongTimer = setTimeout(() => {
        this.pongTimer = null
        if (!this.closed && gen === this.generation && this.socket === ws) {
          // A socket that died silently (sleep, network switch) never closes on its own.
          this.socket = null
          ws.removeAllListeners()
          terminateSafe(ws)
          this.scheduleReconnect(gen)
        }
      }, this.opts.pongTimeoutMs ?? DEFAULT_PONG_TIMEOUT_MS)
      this.pongTimer.unref?.()
    }, this.opts.idleMs ?? DEFAULT_IDLE_MS)
    this.idleTimer.unref?.()
  }

  private scheduleReconnect(gen: number): void {
    if (this.closed || gen !== this.generation) {
      return
    }
    this.clearTimers()
    if (this.everConnected) {
      this.safe(this.opts.onReconnecting)
    }
    const base = this.opts.backoffBaseMs ?? BACKOFF_BASE_MS
    const delay = Math.min(BACKOFF_MAX_MS, base * 2 ** this.attempt) + Math.random() * base
    this.attempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connect(gen)
    }, delay)
    this.reconnectTimer.unref?.()
  }
}
