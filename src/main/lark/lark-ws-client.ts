/**
 * Minimal Feishu/Lark WebSocket Long Connection client over `ws` + `fetchWithNodeEnvProxy`.
 * Replaces `@larksuiteoapi/node-sdk` WSClient + EventDispatcher for Orca's Lark connector.
 *
 * Protocol reference (@larksuiteoapi/node-sdk@1.77.0 lib/index.js):
 * - Event envelope unwrap & handler dispatch (RequestHandle.parse / EventDispatcher): lib/index.js:100893-100916, 101100-101123
 * - Protobuf pbbp2.Frame / pbbp2.Header wire schema: lib/index.js:101512-101969 (./lark-pbbp2.ts)
 * - Default WSConfig (120s ping, -1 reconnectCount, 120s interval, 30s nonce): lib/index.js:102193-102239
 * - Multi-part DataCache fragment reassembly & 10s expiry: lib/index.js:102241-102329 (./lark-ws-frame-handler.ts)
 * - Error codes, frame methods, header keys, message types, HTTP ACK codes: lib/index.js:102331-102370
 * - Liveness pong watchdog (armLiveness / clearLiveness): lib/index.js:102498-102518
 * - Socket detachment with 'error' sink before terminate/close (node-sdk#197): lib/index.js:102535-102544
 * - Endpoint discovery POST /callback/ws/endpoint & error classification: lib/index.js:102584-102656
 * - WebSocket handshake & handshakeTimeoutMs watchdog: lib/index.js:102657-102710
 * - Generation-guarded reconnect loop (nonce jitter, interval, count): lib/index.js:102711-102857
 * - Control pingLoop (method=0, type=ping, SeqID=0, LogID=0, service=serviceId): lib/index.js:102858-102877
 * - Inbound frame dispatch & error isolation (communicate): lib/index.js:102878-102909
 * - Pong handling & live ClientConfig update (handleControlData): lib/index.js:102910-102941
 * - Data event handling, handler invocation, and 3s ACK frame (handleEventData/sendMessage): lib/index.js:102942-103004
 *   (Note: SDK 1.77.0 line 102990 computes biz_rt as startTime - endTime; we report elapsed endTime - startTime.)
 * - Manual close({ force }) & start() appId validation (/^cli_[0-9a-fA-F]{16}$/): lib/index.js:103038-103099
 */
import WebSocket, { type RawData } from 'ws'
import {
  encodeLarkPingFrame,
  LarkFragmentCache,
  processLarkInboundRaw,
  type LarkWsEventHandlers
} from './lark-ws-frame-handler'
import {
  detachAndCloseLarkSocket,
  LARK_WS_DEFAULT_CONFIG,
  openLarkWebSocket,
  pullLarkWsEndpoint
} from './lark-ws-protocol'

export type { LarkWsEventHandler, LarkWsEventHandlers } from './lark-ws-frame-handler'

const LARK_APP_ID_PATTERN = /^cli_[0-9a-fA-F]{16}$/

export type LarkWsClientOptions = {
  appId: string
  appSecret: string
  domain: string
  autoReconnect?: boolean
  handshakeTimeoutMs?: number
  pingTimeoutSec?: number
  fetchFn?: typeof fetch
  random?: () => number
  onReady?: () => void
  onReconnecting?: () => void
  onReconnected?: () => void
  onError?: (error: Error) => void
}

type ConnectResult = { ok: true } | { ok: false; retryable: boolean; error?: string }

export class LarkWsClient {
  private readonly opts: LarkWsClientOptions
  private readonly fragmentCache = new LarkFragmentCache()
  private readonly config = { ...LARK_WS_DEFAULT_CONFIG }
  private handlers: LarkWsEventHandlers = {}
  private serviceId = 0
  private socket: WebSocket | null = null
  private pendingSocket: WebSocket | null = null
  private pullAbortController: AbortController | null = null
  private readonly timers: {
    ping?: ReturnType<typeof setTimeout>
    reconnect?: ReturnType<typeof setTimeout>
    liveness?: ReturnType<typeof setTimeout>
  } = {}
  private generation = 0
  private isConnecting = false
  private closed = false
  private hasEverConnected = false

  constructor(options: LarkWsClientOptions) {
    this.opts = options
  }

  start(handlers: LarkWsEventHandlers): void {
    if (!LARK_APP_ID_PATTERN.test(this.opts.appId)) {
      return
    }
    this.closed = false
    this.handlers = handlers
    void this.reConnect(true)
  }

  close(params: { force?: boolean } = {}): void {
    this.closed = true
    this.generation += 1
    this.pullAbortController?.abort()
    this.pullAbortController = null
    this.clearTimers()
    this.fragmentCache.clear()
    this.isConnecting = false
    if (this.pendingSocket) {
      detachAndCloseLarkSocket(this.pendingSocket, true)
      this.pendingSocket = null
    }
    if (this.socket) {
      detachAndCloseLarkSocket(this.socket, params.force ?? false)
      this.socket = null
    }
  }

  private isActive(socket: WebSocket, gen: number): boolean {
    return !this.closed && gen === this.generation && this.socket === socket
  }

  private clearTimers(): void {
    clearTimeout(this.timers.ping)
    clearTimeout(this.timers.reconnect)
    clearTimeout(this.timers.liveness)
    this.timers.ping = this.timers.reconnect = this.timers.liveness = undefined
  }

  private safeInvoke<T extends unknown[]>(
    fn: ((...args: T) => void) | undefined,
    ...args: T
  ): void {
    try {
      fn?.(...args)
    } catch (error) {
      console.warn('[lark-ws] lifecycle callback error', error)
    }
  }

  private async tryConnect(gen: number): Promise<ConnectResult> {
    const abortController = new AbortController()
    this.pullAbortController = abortController
    const pull = await pullLarkWsEndpoint({
      domain: this.opts.domain,
      appId: this.opts.appId,
      appSecret: this.opts.appSecret,
      fetchFn: this.opts.fetchFn,
      signal: abortController.signal
    })
    if (this.pullAbortController === abortController) {
      this.pullAbortController = null
    }
    if (this.closed || gen !== this.generation) {
      return { ok: false, retryable: true }
    }
    if (!pull.ok) {
      return pull
    }
    const parsedServiceId = Number(pull.serviceId)
    this.serviceId = Number.isInteger(parsedServiceId) ? parsedServiceId : 0
    Object.assign(this.config, pull.configPatch)
    const ok = await openLarkWebSocket({
      connectUrl: pull.connectUrl,
      handshakeTimeoutMs: this.opts.handshakeTimeoutMs ?? 0,
      onPending: (ws, pending) => {
        if (pending) {
          this.pendingSocket = ws
        } else if (this.pendingSocket === ws) {
          this.pendingSocket = null
        }
      },
      onOpen: (ws) => {
        if (this.closed || gen !== this.generation) {
          return false
        }
        this.socket = ws
        this.attachHandlers(ws, gen)
        this.pingLoop(ws, gen)
        return true
      }
    })
    return ok ? { ok: true } : { ok: false, retryable: true }
  }

  private async reConnect(isStart = false): Promise<void> {
    if (this.closed || (this.isConnecting && !isStart)) {
      return
    }
    this.isConnecting = true
    const gen = ++this.generation
    this.clearTimers()
    if (this.socket) {
      detachAndCloseLarkSocket(this.socket, true)
      this.socket = null
    }
    if (isStart) {
      let result: ConnectResult = { ok: false, retryable: true }
      try {
        result = await this.tryConnect(gen)
      } finally {
        this.isConnecting = false
      }
      if (!this.handleAttempt(gen, result, true) && !this.closed && gen === this.generation) {
        void this.reConnect(false)
      }
      return
    }
    if (this.opts.autoReconnect === false) {
      this.isConnecting = false
      if (!this.hasEverConnected) {
        this.safeInvoke(
          this.opts.onError,
          new Error('WebSocket connect failed and autoReconnect is disabled')
        )
      }
      return
    }
    if (this.hasEverConnected) {
      this.safeInvoke(this.opts.onReconnecting)
    }
    const nonceDelayMs =
      this.config.reconnectNonceMs > 0
        ? this.config.reconnectNonceMs * (this.opts.random ?? Math.random)()
        : 0
    this.scheduleReconnect(gen, 0, nonceDelayMs)
  }

  private handleAttempt(gen: number, result: ConnectResult, isStart: boolean): boolean {
    if (this.closed) {
      this.close({ force: true })
      return true
    }
    if (gen !== this.generation) {
      return true
    }
    if (result.ok) {
      this.isConnecting = false
      const wasConnected = this.hasEverConnected
      this.hasEverConnected = true
      this.safeInvoke(!isStart && wasConnected ? this.opts.onReconnected : this.opts.onReady)
      return true
    }
    if (!result.retryable) {
      this.isConnecting = false
      this.hasEverConnected = false
      this.safeInvoke(this.opts.onError, new Error(result.error ?? 'WebSocket connect failed'))
      return true
    }
    return false
  }

  private scheduleReconnect(gen: number, prevCount: number, delayMs: number): void {
    this.timers.reconnect = setTimeout(() => {
      this.timers.reconnect = undefined
      void this.runReconnectAttempt(gen, prevCount)
    }, delayMs)
    this.timers.reconnect.unref?.()
  }

  private async runReconnectAttempt(gen: number, prevCount: number): Promise<void> {
    if (this.closed || gen !== this.generation) {
      return
    }
    const count = prevCount + 1
    const result = await this.tryConnect(gen)
    if (this.handleAttempt(gen, result, false)) {
      return
    }
    if (this.config.reconnectCount >= 0 && count >= this.config.reconnectCount) {
      this.isConnecting = false
      this.safeInvoke(
        this.opts.onError,
        new Error(`WebSocket reconnect exhausted after ${count} attempts`)
      )
      return
    }
    this.scheduleReconnect(gen, count, this.config.reconnectIntervalMs)
  }

  private pingLoop(socket: WebSocket, gen: number): void {
    if (!this.isActive(socket, gen)) {
      return
    }
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(encodeLarkPingFrame(this.serviceId), () => undefined)
      const pingTimeoutSec = this.opts.pingTimeoutSec ?? 0
      if (pingTimeoutSec > 0) {
        clearTimeout(this.timers.liveness)
        this.timers.liveness = setTimeout(() => {
          this.timers.liveness = undefined
          if (this.socket === socket && !this.closed) {
            try {
              socket.terminate()
            } catch {}
          }
        }, pingTimeoutSec * 1000)
        this.timers.liveness.unref?.()
      }
    }
    this.timers.ping = setTimeout(() => {
      this.timers.ping = undefined
      this.pingLoop(socket, gen)
    }, this.config.pingIntervalMs)
    this.timers.ping.unref?.()
  }

  private attachHandlers(socket: WebSocket, gen: number): void {
    socket.removeAllListeners()
    socket.on('message', (raw: RawData) => {
      if (!this.isActive(socket, gen)) {
        return
      }
      clearTimeout(this.timers.liveness)
      this.timers.liveness = undefined
      void processLarkInboundRaw({
        raw,
        fragmentCache: this.fragmentCache,
        handlers: this.handlers,
        onConfigPatch: (patch) => Object.assign(this.config, patch)
      })
        .then((ack) => {
          if (ack && this.isActive(socket, gen) && socket.readyState === WebSocket.OPEN) {
            socket.send(ack, () => undefined)
          }
        })
        .catch((error: unknown) => {
          console.warn('[lark-ws] failed to handle inbound frame', error)
        })
    })
    socket.on('error', () => undefined)
    socket.on('close', () => {
      if (!this.isActive(socket, gen)) {
        return
      }
      this.socket = null
      this.clearTimers()
      void this.reConnect(false)
    })
  }
}
