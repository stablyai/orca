/**
 * Minimal Feishu/Lark WebSocket Long Connection client over `ws` + `fetchWithNodeEnvProxy`.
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
import { createEnvProxiedWebSocket } from '../../shared/network/websocket/env-proxy-websocket-agent'
import { fetchWithNodeEnvProxy } from '../network/node-env-proxy-fetch'
import { asLarkNumber, asLarkRecord, asLarkString } from './lark-http-transport'
import {
  applyLarkWsConfig,
  encodePbbp2Frame,
  processLarkWsFrame,
  type LarkFragmentMap,
  type LarkWsEventHandlers,
  type LarkWsTimingConfig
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
type EndpointResult =
  | { ok: true; url: string; serviceId: number; rawConfig: unknown }
  | { ok: false; retryable: boolean; error?: string }

function detachAndTerminate(socket: WebSocket): void {
  socket.removeAllListeners()
  // Keep an 'error' sink so async abortHandshake() errors cannot crash Node (larksuite/node-sdk#197).
  socket.on('error', () => undefined)
  try {
    socket.terminate()
  } catch {}
}

export class LarkWsClient {
  private readonly cfg: LarkWsTimingConfig = {
    pingMs: 120_000,
    reconnectCount: -1,
    intervalMs: 120_000,
    nonceMs: 30_000
  }
  private readonly fragments: LarkFragmentMap = new Map()
  private readonly timers: Partial<Record<TimerKey, ReturnType<typeof setTimeout>>> = {}
  private handlers: LarkWsEventHandlers = {}
  private serviceId = 0
  private socket: WebSocket | null = null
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
    this.dropSocket()
  }

  private dropSocket(): void {
    if (this.socket) {
      detachAndTerminate(this.socket)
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
    for (const key of ['ping', 'reconnect', 'liveness'] as const) {
      clearTimeout(this.timers[key])
      this.timers[key] = undefined
    }
  }

  private isActive(socket: WebSocket, gen: number): boolean {
    return !this.closed && gen === this.generation && this.socket === socket
  }

  private async pullEndpoint(): Promise<EndpointResult> {
    try {
      const res = await fetchWithNodeEnvProxy(
        `${this.opts.domain.replace(/\/+$/, '')}/callback/ws/endpoint`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            locale: 'zh',
            'User-Agent': 'orca-lark-ws/1.0'
          },
          body: JSON.stringify({ AppID: this.opts.appId, AppSecret: this.opts.appSecret }),
          signal: AbortSignal.timeout(15_000)
        }
      )
      const body = res.ok ? asLarkRecord(await res.json()) : null
      const code = asLarkNumber(body?.code)
      if (code === undefined || code === 1000040343) {
        return { ok: false, retryable: true }
      }
      // Check code before reading data so fatal error bodies without `data` surface as failed (SDK destructures data first).
      if (code !== 0) {
        const reason = code === 1 ? 'system busy' : (asLarkString(body?.msg) ?? '')
        return {
          ok: false,
          retryable: false,
          error: `pullConnectConfig failed: code=${code}, msg=${reason}`
        }
      }
      const data = asLarkRecord(body?.data)
      const url = asLarkString(data?.URL)
      if (!url) {
        return { ok: false, retryable: true }
      }
      const sid = Number(new URL(url).searchParams.get('service_id') ?? '')
      return {
        ok: true,
        url,
        serviceId: Number.isInteger(sid) ? sid : 0,
        rawConfig: data?.ClientConfig
      }
    } catch {
      return { ok: false, retryable: true }
    }
  }

  private openSocket(url: string, gen: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let ws: WebSocket
      try {
        ws = createEnvProxiedWebSocket(url)
      } catch {
        resolve(false)
        return
      }
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (ok: boolean): void => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          if (!ok) {
            detachAndTerminate(ws)
          }
          resolve(ok)
        }
      }
      if ((this.opts.handshakeTimeoutMs ?? 0) > 0) {
        timer = setTimeout(() => finish(false), this.opts.handshakeTimeoutMs)
        timer.unref?.()
      }
      ws.once('open', () => {
        if (this.closed || gen !== this.generation) {
          finish(false)
          return
        }
        this.socket = ws
        this.attachHandlers(ws, gen)
        this.pingLoop(ws, gen)
        finish(true)
      })
      ws.once('error', () => finish(false))
      ws.once('close', () => finish(false))
    })
  }

  private async connectLoop(gen: number, isStart: boolean): Promise<void> {
    this.clearTimers()
    this.dropSocket()
    if (!isStart && this.hasEverConnected) {
      this.safeCall(this.opts.onReconnecting)
    }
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
      const pull = await this.pullEndpoint()
      if (this.closed || gen !== this.generation) {
        return
      }
      if (!pull.ok && !pull.retryable) {
        this.hasEverConnected = false
        this.safeCall(this.opts.onError, new Error(pull.error ?? 'WebSocket connect failed'))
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
        if (this.closed || gen !== this.generation) {
          return
        }
      }
      const retries = isStart ? attempt : attempt + 1
      if (this.cfg.reconnectCount >= 0 && retries >= this.cfg.reconnectCount) {
        this.safeCall(
          this.opts.onError,
          new Error(`WebSocket reconnect exhausted after ${retries} attempts`)
        )
        return
      }
    }
  }

  private pingLoop(socket: WebSocket, gen: number): void {
    if (!this.isActive(socket, gen)) {
      return
    }
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(
        encodePbbp2Frame({
          seqId: 0n,
          logId: 0n,
          service: this.serviceId,
          method: 0,
          headers: [{ key: 'type', value: 'ping' }]
        }),
        () => undefined
      )
      if ((this.opts.pingTimeoutSec ?? 0) > 0) {
        this.armTimer('liveness', (this.opts.pingTimeoutSec ?? 0) * 1000, () => {
          if (this.isActive(socket, gen)) {
            try {
              socket.terminate()
            } catch {}
          }
        })
      }
    }
    this.armTimer('ping', this.cfg.pingMs, () => this.pingLoop(socket, gen))
  }

  private attachHandlers(socket: WebSocket, gen: number): void {
    socket.removeAllListeners()
    socket.on('message', (raw: RawData) => {
      if (!this.isActive(socket, gen)) {
        return
      }
      clearTimeout(this.timers.liveness)
      this.timers.liveness = undefined
      const buf = Buffer.isBuffer(raw)
        ? raw
        : Array.isArray(raw)
          ? Buffer.concat(raw)
          : Buffer.from(raw)
      void processLarkWsFrame(buf, this.cfg, this.fragments, this.handlers, (m, e) =>
        this.warn(m, e)
      )
        .then((ack) => {
          if (ack && this.isActive(socket, gen) && socket.readyState === WebSocket.OPEN) {
            socket.send(ack, () => undefined)
          }
        })
        .catch((err: unknown) => this.warn('[lark-ws] failed to handle inbound frame', err))
    })
    socket.on('error', () => undefined)
    socket.on('close', () => {
      if (this.isActive(socket, gen)) {
        this.socket = null
        this.fragments.clear()
        void this.connectLoop(++this.generation, false)
      }
    })
  }
}
