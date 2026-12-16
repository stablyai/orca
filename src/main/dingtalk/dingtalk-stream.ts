import { networkInterfaces } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket from 'ws'
import {
  DINGTALK_CLIENT_AUTH_FAILED,
  DINGTALK_SETUP_FAILED,
  type DingTalkCredentials,
  type DingTalkStreamState
} from '../../shared/connector-bot-dingtalk-contract'
import { createRoutedWebSocketAgentSelector } from '../network/websocket-proxy-route'
import type { DingTalkDiagnostics } from './dingtalk-diagnostics'
import {
  type DingTalkHttp,
  DingTalkRequestError,
  dingTalkRecord,
  dingTalkString
} from './dingtalk-http'

const ROBOT_TOPIC = '/v1.0/im/bot/messages/get'
const FRAME_LIMIT = 2_048
const USER_AGENT = 'Orca-DingTalk/1.0'

function localAddress(): string {
  for (const interfaces of Object.values(networkInterfaces())) {
    const address = interfaces?.find((entry) => entry.family === 'IPv4' && !entry.internal)?.address
    if (address) {
      return address
    }
  }
  return '127.0.0.1'
}

export async function verifyDingTalkCredentials(
  http: DingTalkHttp,
  credentials: DingTalkCredentials,
  signal: AbortSignal,
  allowLoopback?: boolean
): Promise<void> {
  try {
    await openDingTalkGateway(http, credentials, signal, allowLoopback)
    signal.throwIfAborted()
  } catch (error) {
    throw new Error(
      error instanceof DingTalkRequestError && error.kind === 'auth_error'
        ? DINGTALK_CLIENT_AUTH_FAILED
        : DINGTALK_SETUP_FAILED
    )
  }
}

export async function openDingTalkGateway(
  http: DingTalkHttp,
  credentials: DingTalkCredentials,
  signal: AbortSignal,
  allowLoopback = false
): Promise<URL> {
  const body = await http.request(
    '/v1.0/gateway/connections/open',
    {
      ...credentials,
      ua: USER_AGENT,
      localIp: localAddress(),
      subscriptions: [{ type: 'CALLBACK', topic: ROBOT_TOPIC }]
    },
    { signal }
  )
  const ticket = dingTalkString(body.ticket)
  let url: URL
  try {
    url = new URL(dingTalkString(body.endpoint) ?? '')
  } catch {
    throw new DingTalkRequestError('rejected')
  }
  const production = url.protocol === 'wss:' && url.hostname.endsWith('.dingtalk.com') && !url.port
  const local = allowLoopback && url.protocol === 'ws:' && url.hostname === '127.0.0.1'
  if (!ticket || url.username || url.password || (!production && !local)) {
    throw new DingTalkRequestError('rejected')
  }
  url.searchParams.set('ticket', ticket)
  return url
}

function decode(value: string): Record<string, unknown> | undefined {
  try {
    return dingTalkRecord(JSON.parse(value))
  } catch {
    return undefined
  }
}

type Options = {
  http: DingTalkHttp
  credentials: DingTalkCredentials
  diagnostics: DingTalkDiagnostics
  onState: (state: DingTalkStreamState) => void
  onMessage: (event: Record<string, unknown>) => Promise<void>
  allowLoopback?: boolean
  heartbeatMs?: number
}

export class DingTalkStream {
  private readonly agentForUrl = createRoutedWebSocketAgentSelector()
  private readonly seen = new Set<string>()
  private readonly lifetime = new AbortController()
  private started = false

  constructor(private readonly options: Options) {}

  start(): void {
    if (this.started || this.lifetime.signal.aborted) {
      return
    }
    this.started = true
    void this.run()
  }

  stop(): void {
    this.lifetime.abort()
    this.options.onState('off')
  }

  private async run(): Promise<void> {
    const signal = this.lifetime.signal
    this.options.onState('connecting')
    let attempt = 0
    while (!signal.aborted) {
      let immediate = false
      let openedAt: number | undefined
      try {
        const url = await openDingTalkGateway(
          this.options.http,
          this.options.credentials,
          signal,
          this.options.allowLoopback
        )
        signal.throwIfAborted()
        immediate = await this.session(url, () => {
          openedAt = Date.now()
          this.options.onState('connected')
        })
      } catch (error) {
        if (signal.aborted) {
          return
        }
        if (
          error instanceof DingTalkRequestError &&
          (error.kind === 'auth_error' || error.kind === 'rejected')
        ) {
          this.options.onState(error.kind === 'auth_error' ? 'auth_error' : 'off')
          return
        }
      }
      if (signal.aborted) {
        return
      }
      this.options.diagnostics.record('reconnect')
      this.options.onState('reconnecting')
      if (immediate || (openedAt !== undefined && Date.now() - openedAt >= 30_000)) {
        attempt = 0
      }
      if (!immediate) {
        const backoff = Math.min(1_000 * 2 ** Math.min(attempt++, 6), 45_000)
        await delay(backoff * (0.75 + Math.random() / 2), undefined, { signal, ref: false }).catch(
          () => undefined
        )
      }
    }
  }

  private session(url: URL, opened: () => void): Promise<boolean> {
    const signal = this.lifetime.signal
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, {
        agent: this.agentForUrl(url.href),
        handshakeTimeout: 12_000,
        maxPayload: 512 * 1024
      })
      const heartbeatMs = this.options.heartbeatMs ?? 120_000
      let watchdog: ReturnType<typeof setTimeout> | undefined
      let keepalive: ReturnType<typeof setTimeout> | undefined
      let finished = false
      const finish = (immediate = false, auth = false) => {
        if (finished) {
          return
        }
        finished = true
        clearTimeout(watchdog)
        clearTimeout(keepalive)
        signal.removeEventListener('abort', abort)
        socket.terminate()
        if (auth) {
          reject(new DingTalkRequestError('auth_error', 401))
        } else {
          resolve(immediate)
        }
      }
      const abort = () => finish()
      const schedulePing = () => {
        keepalive = setTimeout(() => {
          if (finished || socket.readyState !== WebSocket.OPEN) {
            return
          }
          socket.ping()
          schedulePing()
        }, heartbeatMs / 4).unref()
      }
      const armWatchdog = () => {
        if (!finished) {
          clearTimeout(watchdog)
          watchdog = setTimeout(() => finish(), heartbeatMs).unref()
        }
      }
      signal.addEventListener('abort', abort, { once: true })
      socket.on('close', abort)
      socket.on('error', abort)
      socket.on('unexpected-response', (_request, response) => {
        response.resume()
        finish(false, response.statusCode === 401)
      })
      socket.on('open', () => {
        if (finished) {
          return
        }
        armWatchdog()
        schedulePing()
        opened()
      })
      socket.on('ping', armWatchdog)
      socket.on('pong', armWatchdog)
      socket.on('message', (raw, binary) => {
        if (finished || binary) {
          return
        }
        const frame = decode(raw.toString())
        if (!frame) {
          this.options.diagnostics.record('invalid_frame')
          return
        }
        const result = this.handleFrame(socket, frame)
        if (result === 'disconnect') {
          finish(true)
        } else if (result === 'activity') {
          armWatchdog()
        }
      })
    })
  }

  private handleFrame(
    socket: WebSocket,
    frame: Record<string, unknown>
  ): 'disconnect' | 'activity' | undefined {
    const headers = dingTalkRecord(frame.headers)
    const topic = headers?.topic
    if (frame.type === 'SYSTEM' && topic === 'disconnect') {
      return 'disconnect'
    }
    const messageId = dingTalkString(headers?.messageId)
    if (!messageId || socket.readyState !== WebSocket.OPEN) {
      return undefined
    }
    const event = typeof frame.data === 'string' ? decode(frame.data) : undefined
    const ping = frame.type === 'SYSTEM' && topic === 'ping'
    const robot = frame.type === 'CALLBACK' && topic === ROBOT_TOPIC
    socket.send(
      JSON.stringify({
        code: ping || robot ? 200 : 404,
        headers: { messageId, contentType: 'application/json' },
        message: ping || robot ? 'OK' : 'Not Found',
        data: ping ? JSON.stringify({ opaque: event?.opaque }) : '{"response":null}'
      })
    )
    if (!event) {
      this.options.diagnostics.record('invalid_frame')
      return undefined
    }
    if (!robot) {
      return ping ? 'activity' : undefined
    }
    if (this.seen.has(messageId)) {
      this.options.diagnostics.record('duplicate')
      return 'activity'
    }
    this.seen.add(messageId)
    if (this.seen.size > FRAME_LIMIT) {
      this.seen.delete(this.seen.values().next().value!)
    }
    queueMicrotask(() => {
      if (!this.lifetime.signal.aborted) {
        void this.options
          .onMessage(event)
          .catch(() => this.options.diagnostics.record('delivery_failed'))
      }
    })
    return 'activity'
  }
}
