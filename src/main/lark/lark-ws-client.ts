/**
 * Minimal Feishu/Lark WebSocket Long Connection client over `ws` + Orca's proxy-aware network stack.
 * Replaces `@larksuiteoapi/node-sdk` WSClient + EventDispatcher for Orca's Lark connector.
 *
 * Protocol reference (@larksuiteoapi/node-sdk@1.77.0 lib/index.js):
 * - Event envelope unwrap & dispatch (RequestHandle.parse / EventDispatcher): 100893-100916, 101100-101123
 * - Protobuf pbbp2.Frame / pbbp2.Header, DataCache reassembly & ACK: 101512-101969, 102241-102329, 102910-103004 (see ./lark-pbbp2.ts)
 * - Default WSConfig (120s ping, -1 reconnectCount, 120s interval, 30s nonce) & enums: 102193-102239, 102331-102370
 * - Liveness pong watchdog & detachSocket error sink (node-sdk#197): 102498-102544
 *   (Liveness intentionally differs: the deadline runs from the first unanswered ping; only inbound frames clear it.)
 * - Endpoint discovery POST /callback/ws/endpoint & error classification: 102584-102656
 * - WebSocket handshake, handshakeTimeoutMs & reconnect loop (nonce/interval/count): 102657-102857
 * - Control pingLoop (method=0, type=ping, SeqID=0, LogID=0, service=serviceId): 102858-102877
 *   (Note: SDK 1.77.0 line 102990 computes biz_rt as startTime - endTime; we report elapsed endTime - startTime.)
 */
import * as tls from 'node:tls'
import WebSocket, { type RawData } from 'ws'
import { createEnvProxiedWebSocket } from '#shared/network/websocket/env-proxy-websocket-agent'
import { createRoutedWebSocketAgentSelector } from '../network/websocket-proxy-route'
import {
  applyLarkWsConfig,
  defaultLarkWsConfig,
  encodeLarkPingFrame,
  processLarkWsFrame,
  type LarkFragmentMap,
  type LarkWsEventHandlers
} from './lark-pbbp2'
import { pullLarkWsEndpoint } from './lark-ws-endpoint'

type LarkWsErrorInfo = {
  code?: number
  authRejected: boolean
}

type LarkWsClientOptions = {
  appId: string
  appSecret: string
  domain: string
  /** `host[:port]` of a company's own server; it may use the company's certificates. */
  serverAddress?: string
  handshakeTimeoutMs?: number
  pingTimeoutSec?: number
  onReady?: () => void
  onReconnecting?: () => void
  onReconnected?: () => void
  onError?: (error: Error, info: LarkWsErrorInfo) => void
}
type TimerKey = 'ping' | 'reconnect' | 'liveness'
// Its API is reached through Chromium, which trusts the computer's certificates; Node alone does not.
function computerCertificates(): string[] | undefined {
  if (process.env.NODE_USE_SYSTEM_CA === '0') {
    return undefined
  }
  try {
    return [...tls.getCACertificates('default'), ...tls.getCACertificates('system')]
  } catch {
    return undefined
  }
}
const noopErrorSink = (): void => undefined
// Attach an 'error' sink before terminate() so closing a connecting socket never throws uncaught.
function terminateSafe(ws: WebSocket): void {
  ws.on('error', noopErrorSink)
  try {
    ws.terminate()
  } catch {}
}

export class LarkWsClient {
  private readonly cfg = defaultLarkWsConfig()
  private readonly fragments: LarkFragmentMap = new Map()
  private readonly timers: Partial<Record<TimerKey, ReturnType<typeof setTimeout>>> = {}
  private readonly wsAgentFor = createRoutedWebSocketAgentSelector()
  private readonly ca: string[] | undefined
  private handlers: LarkWsEventHandlers = {}
  private serviceId = 0
  private socket: WebSocket | null = null
  private detachOwnListeners: (() => void) | null = null
  private cancelPendingHandshake: (() => void) | null = null
  private generation = 0
  private closed = false
  private hasEverConnected = false
  private lastWarnAt = 0

  constructor(private readonly opts: LarkWsClientOptions) {
    this.ca = opts.serverAddress ? computerCertificates() : undefined
  }

  private warn(msg: string, err?: unknown): void {
    const now = Date.now()
    if (now - this.lastWarnAt >= 30_000) {
      this.lastWarnAt = now
      // Log error name only so JSON.parse SyntaxError messages never leak event payload snippets.
      console.warn(msg, err instanceof Error ? err.name : '')
    }
  }

  private safeCall<T extends unknown[]>(fn: ((...args: T) => void) | undefined, ...args: T): void {
    try {
      fn?.(...args)
    } catch (err) {
      this.warn('[lark-ws] lifecycle callback failed', err)
    }
  }

  start(handlers: LarkWsEventHandlers): void {
    this.closed = false
    this.handlers = handlers
    void this.connectLoop(++this.generation, true)
  }

  close(): void {
    this.closed = true
    this.generation += 1
    this.clearTimers()
    this.fragments.clear()
    this.cancelPendingHandshake?.()
    this.dropSocket()
  }

  private dropSocket(): void {
    this.detachOwnListeners?.()
    this.detachOwnListeners = null
    if (this.socket) {
      terminateSafe(this.socket)
      this.socket = null
    }
  }

  private armTimer(key: TimerKey, ms: number, fn: () => void): void {
    clearTimeout(this.timers[key])
    const t = setTimeout(() => {
      this.timers[key] = undefined
      fn()
    }, ms)
    t.unref?.()
    this.timers[key] = t
  }

  private clearTimers(): void {
    Object.values(this.timers).forEach(clearTimeout)
    this.timers.ping = this.timers.reconnect = this.timers.liveness = undefined
  }

  private isActive(socket: WebSocket, gen: number): boolean {
    return !this.closed && gen === this.generation && this.socket === socket
  }

  private openSocket(url: string, gen: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let ws: WebSocket
      try {
        const handshakeTimeout =
          (this.opts.handshakeTimeoutMs ?? 0) > 0 ? this.opts.handshakeTimeoutMs : 15_000
        ws = createEnvProxiedWebSocket(url, {
          agent: this.wsAgentFor(url),
          ...(this.ca ? { ca: this.ca } : {}),
          perMessageDeflate: false,
          maxPayload: 4 * 1024 * 1024,
          handshakeTimeout
        })
      } catch {
        resolve(false)
        return
      }
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const onOpen = (): void => {
        if (this.closed || gen !== this.generation) {
          finish(false)
          return
        }
        this.socket = ws
        this.attachHandlers(ws, gen)
        this.pingLoop(ws, gen)
        finish(true)
      }
      const onFail = (): void => finish(false)
      const finish = (ok: boolean): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        if (this.cancelPendingHandshake === onFail) {
          this.cancelPendingHandshake = null
        }
        ws.off('open', onOpen)
        ws.off('error', onFail)
        ws.off('close', onFail)
        if (!ok) {
          terminateSafe(ws)
        }
        resolve(ok)
      }
      this.cancelPendingHandshake = onFail
      if ((this.opts.handshakeTimeoutMs ?? 0) > 0) {
        timer = setTimeout(onFail, this.opts.handshakeTimeoutMs)
        timer.unref?.()
      }
      ws.once('open', onOpen)
      ws.once('error', onFail)
      ws.once('close', onFail)
    })
  }

  private async connectLoop(gen: number, isStart: boolean): Promise<void> {
    this.clearTimers()
    this.dropSocket()
    if (!isStart && this.hasEverConnected) {
      this.safeCall(this.opts.onReconnecting)
    }
    let maxRetries: number | null = isStart ? null : this.cfg.reconnectCount
    for (let attempt = 0; !this.closed && gen === this.generation; attempt += 1) {
      if (!isStart || attempt > 0) {
        const delayMs =
          attempt === 0 || (isStart && attempt === 1)
            ? this.cfg.nonceMs * Math.random()
            : this.cfg.intervalMs
        const keepGoing = await new Promise<boolean>((resolve) =>
          this.armTimer('reconnect', delayMs, () =>
            resolve(!this.closed && gen === this.generation)
          )
        )
        if (!keepGoing) {
          return
        }
      }
      const pull = await pullLarkWsEndpoint(this.opts)
      if (this.closed || gen !== this.generation) {
        return
      }
      if (!pull.ok && !pull.retryable) {
        this.hasEverConnected = false
        this.safeCall(this.opts.onError, new Error(pull.error), {
          code: pull.code,
          authRejected: pull.authRejected
        })
        return
      }
      if (pull.ok) {
        this.serviceId = pull.serviceId
        applyLarkWsConfig(this.cfg, pull.rawConfig)
        if (await this.openSocket(pull.url, gen)) {
          const wasConnected = this.hasEverConnected
          this.hasEverConnected = true
          this.safeCall(wasConnected ? this.opts.onReconnected : this.opts.onReady)
          return
        }
      }
      if (this.closed || gen !== this.generation) {
        return
      }
      maxRetries ??= this.cfg.reconnectCount
      const retries = isStart ? attempt : attempt + 1
      if (retries > 0 && maxRetries >= 0 && retries >= maxRetries) {
        this.safeCall(
          this.opts.onError,
          new Error(`WebSocket reconnect exhausted after ${retries} attempts`),
          { authRejected: false }
        )
        return
      }
      if (isStart && attempt === 0) {
        this.safeCall(this.opts.onReconnecting)
      }
    }
  }

  private pingLoop(socket: WebSocket, gen: number): void {
    if (!this.isActive(socket, gen)) {
      return
    }
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(encodeLarkPingFrame(this.serviceId), noopErrorSink)
      const timeoutMs = (this.opts.pingTimeoutSec ?? 0) * 1000
      // Keep the first unanswered ping's deadline: re-arming on every ping would postpone
      // the timeout forever whenever the server's PingInterval is shorter than it.
      if (timeoutMs > 0 && this.timers.liveness === undefined) {
        this.armTimer('liveness', timeoutMs, () => {
          if (this.isActive(socket, gen)) {
            terminateSafe(socket)
          }
        })
      }
    }
    this.armTimer('ping', this.cfg.pingMs, () => this.pingLoop(socket, gen))
  }

  private attachHandlers(socket: WebSocket, gen: number): void {
    const onMessage = (raw: RawData): void => {
      if (!this.isActive(socket, gen)) {
        return
      }
      clearTimeout(this.timers.liveness)
      this.timers.liveness = undefined
      void processLarkWsFrame(raw, this.cfg, this.fragments, this.handlers, (m, e) =>
        this.warn(m, e)
      )
        .then((ack) => {
          if (ack && this.isActive(socket, gen) && socket.readyState === WebSocket.OPEN) {
            socket.send(ack, noopErrorSink)
          }
        })
        .catch((err: unknown) => this.warn('[lark-ws] failed to handle inbound frame', err))
    }
    const onClose = (): void => {
      if (this.isActive(socket, gen)) {
        this.fragments.clear()
        void this.connectLoop(++this.generation, false)
      }
    }
    socket.on('message', onMessage)
    socket.on('error', noopErrorSink)
    socket.on('close', onClose)
    this.detachOwnListeners = () => {
      socket.off('message', onMessage)
      socket.off('error', noopErrorSink)
      socket.off('close', onClose)
    }
  }
}
