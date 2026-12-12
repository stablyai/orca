/**
 * Minimal Feishu/Lark WebSocket Long Connection client over `ws` + Orca's proxy-aware network stack.
 * Replaces `@larksuiteoapi/node-sdk` WSClient + EventDispatcher for Orca's Lark connector.
 *
 * Protocol reference (@larksuiteoapi/node-sdk@1.77.0 lib/index.js):
 * - Event envelope unwrap & dispatch (RequestHandle.parse / EventDispatcher): 100893-100916, 101100-101123
 * - Protobuf pbbp2.Frame / pbbp2.Header, DataCache reassembly & ACK: 101512-101969, 102241-102329, 102910-103004 (see ./lark-pbbp2.ts)
 * - Default WSConfig (120s ping, -1 reconnectCount, 120s interval, 30s nonce) & enums: 102193-102239, 102331-102370
 * - Liveness pong watchdog & detachSocket error sink (node-sdk#197): 102498-102544
 * - Endpoint discovery POST /callback/ws/endpoint & error classification: 102584-102656
 * - WebSocket handshake, handshakeTimeoutMs & reconnect loop (nonce/interval/count): 102657-102857
 * - Control pingLoop (method=0, type=ping, SeqID=0, LogID=0, service=serviceId): 102858-102877
 *   (Note: SDK 1.77.0 line 102990 computes biz_rt as startTime - endTime; we report elapsed endTime - startTime.)
 */
import WebSocket, { type RawData } from 'ws'
import { mainSessionFetch } from '../network/main-session-fetch'
import { createRoutedWebSocketAgentSelector } from '../network/websocket-proxy-route'
import { asLarkNumber, asLarkRecord, asLarkString } from './lark-http-transport'
import {
  applyLarkWsConfig,
  defaultLarkWsConfig,
  encodeLarkPingFrame,
  processLarkWsFrame,
  type LarkFragmentMap,
  type LarkWsEventHandlers
} from './lark-pbbp2'

export type { LarkWsEventHandlers } from './lark-pbbp2'
export type LarkWsClientOptions = {
  appId: string
  appSecret: string
  domain: string
  handshakeTimeoutMs?: number
  pingTimeoutSec?: number
  onReady?: () => void
  onReconnecting?: () => void
  onReconnected?: () => void
  onError?: (error: Error) => void
}
type TimerKey = 'ping' | 'reconnect' | 'liveness'
const noopErrorSink = (): void => undefined
const ENDPOINT_HEADERS = {
  'Content-Type': 'application/json',
  locale: 'zh',
  'User-Agent': 'orca-lark-ws/1.0'
}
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
  private handlers: LarkWsEventHandlers = {}
  private serviceId = 0
  private socket: WebSocket | null = null
  private detachOwnListeners: (() => void) | null = null
  private cancelPendingHandshake: (() => void) | null = null
  private generation = 0
  private closed = false
  private hasEverConnected = false
  private lastWarnAt = 0

  constructor(private readonly opts: LarkWsClientOptions) {}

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

  private async pullEndpoint() {
    try {
      const res = await mainSessionFetch(
        `${this.opts.domain.replace(/\/+$/, '')}/callback/ws/endpoint`,
        {
          method: 'POST',
          headers: ENDPOINT_HEADERS,
          body: JSON.stringify({ AppID: this.opts.appId, AppSecret: this.opts.appSecret }),
          signal: AbortSignal.timeout(15_000)
        }
      )
      if (!res.ok) {
        void res.body?.cancel().catch(() => undefined)
        return { ok: false as const, retryable: true }
      }
      const body = asLarkRecord(await res.json())
      const code = asLarkNumber(body?.code)
      if (code === undefined || code === 1000040343) {
        return { ok: false as const, retryable: true }
      }
      // Check code before reading data so fatal error bodies without `data` surface as failed (SDK destructures data first).
      if (code !== 0) {
        const msg = code === 1 ? 'system busy' : (asLarkString(body?.msg) ?? '')
        return {
          ok: false as const,
          retryable: false,
          error: `pullConnectConfig failed: code=${code}, msg=${msg}`
        }
      }
      const data = asLarkRecord(body?.data)
      const url = asLarkString(data?.URL)
      if (!url) {
        return { ok: false as const, retryable: true }
      }
      const sid = Number(new URL(url).searchParams.get('service_id') ?? '')
      return {
        ok: true as const,
        url,
        serviceId: Number.isInteger(sid) ? sid : 0,
        rawConfig: data?.ClientConfig
      }
    } catch {
      return { ok: false as const, retryable: true }
    }
  }

  private openSocket(url: string, gen: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let ws: WebSocket
      try {
        ws = new WebSocket(url, { agent: this.wsAgentFor(url) })
      } catch {
        resolve(false)
        return
      }
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const onOpen = (): void => {
        if (this.closed || gen !== this.generation) {
          return finish(false)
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
        const keepGoing = await new Promise<boolean>((r) =>
          this.armTimer('reconnect', delayMs, () => r(!this.closed && gen === this.generation))
        )
        if (!keepGoing) {
          return
        }
      }
      const pull = await this.pullEndpoint()
      if (this.closed || gen !== this.generation) {
        return
      }
      if (!pull.ok && !pull.retryable) {
        this.hasEverConnected = false
        return this.safeCall(this.opts.onError, new Error(pull.error ?? 'WebSocket connect failed'))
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
        return this.safeCall(
          this.opts.onError,
          new Error(`WebSocket reconnect exhausted after ${retries} attempts`)
        )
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
      if (timeoutMs > 0) {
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
