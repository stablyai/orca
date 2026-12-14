// Ephemeral local HTTP + WebSocket fake of DingTalk's OpenAPI and Stream gateway for offline tests.
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'

export type FakeDingTalkOp = { method: string; path: string; body: Record<string, unknown> }
export type FakeDingTalkAck = { messageId: string; code: number; data: string; at: number }

type FakeApp = { clientSecret: string }

export class FakeDingTalkServer {
  private readonly server: Server
  private readonly wss: WebSocketServer
  private readonly apps = new Map<string, FakeApp>()
  private readonly tokens = new Map<string, string>()
  private readonly tickets = new Map<string, string>()
  private readonly sockets = new Map<string, WebSocket>()
  private readonly waiters = new Map<string, (() => void)[]>()
  private port = 0
  readonly ops: FakeDingTalkOp[] = []
  readonly acks: FakeDingTalkAck[] = []
  readonly connectCounts = new Map<string, number>()
  /** Sockets per robot that are still open, terminated or not by the fake: a second one steals messages. */
  readonly openSockets = new Map<string, Set<WebSocket>>()
  /** Card create/deliver answers 200 with `success:false`, like an app without card permission. */
  cardsFail = false
  /** The next N proactive sends fail with HTTP 500. */
  failSends = 0
  /** This proactive send (1-based, counted across the server's life) fails once with HTTP 500. */
  failSendNumber = 0
  private sendCount = 0
  /** Card creation answers this late, as a slow network would. */
  cardCreateDelayMs = 0
  /** Card updates (status and streaming) answer this HTTP status instead of 200, e.g. an expired card. */
  cardUpdateStatus = 200

  constructor() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => this.handle(req, res, Buffer.concat(chunks).toString('utf8')))
    })
    this.wss = new WebSocketServer({ noServer: true })
    this.server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const clientId = this.tickets.get(url.searchParams.get('ticket') ?? '')
      if (url.pathname !== '/connect' || !clientId) {
        socket.destroy()
        return
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.attach(clientId, ws))
    })
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`
  }

  registerApp(clientId: string, clientSecret: string): void {
    this.apps.set(clientId, { clientSecret })
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a listening TCP server's address is an AddressInfo.
    this.port = (this.server.address() as AddressInfo).port
  }

  async close(): Promise<void> {
    for (const ws of this.sockets.values()) {
      ws.terminate()
    }
    this.wss.close()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  isConnected(clientId: string): boolean {
    return this.sockets.has(clientId)
  }

  waitForClient(clientId: string, minConnects = 1): Promise<void> {
    if (this.sockets.has(clientId) && (this.connectCounts.get(clientId) ?? 0) >= minConnects) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const list = this.waiters.get(clientId) ?? []
      list.push(() => {
        if ((this.connectCounts.get(clientId) ?? 0) >= minConnects) {
          resolve()
        } else {
          void this.waitForClient(clientId, minConnects).then(resolve)
        }
      })
      this.waiters.set(clientId, list)
    })
  }

  /** Pushes a robot message frame and resolves once the client ACKs it. */
  pushMessage(
    clientId: string,
    data: Record<string, unknown>,
    frameId: string = randomUUID()
  ): Promise<FakeDingTalkAck> {
    return this.pushFrame(clientId, {
      specVersion: '1.0',
      type: 'CALLBACK',
      headers: {
        topic: '/v1.0/im/bot/messages/get',
        messageId: frameId,
        contentType: 'application/json',
        time: String(Date.now())
      },
      data: JSON.stringify(data)
    })
  }

  pushSystem(clientId: string, topic: 'ping' | 'disconnect', data = ''): Promise<FakeDingTalkAck> {
    return this.pushFrame(clientId, {
      specVersion: '1.0',
      type: 'SYSTEM',
      headers: { topic, messageId: randomUUID(), contentType: 'application/json' },
      data
    })
  }

  dropClient(clientId: string): void {
    this.sockets.get(clientId)?.terminate()
    this.sockets.delete(clientId)
  }

  opsAt(path: string): FakeDingTalkOp[] {
    return this.ops.filter((op) => op.path === path)
  }

  private pushFrame(clientId: string, frame: Record<string, unknown>): Promise<FakeDingTalkAck> {
    const ws = this.sockets.get(clientId)
    if (!ws) {
      return Promise.reject(new Error(`no stream client for ${clientId}`))
    }
    const headers = frame.headers
    const messageId =
      typeof headers === 'object' && headers !== null && 'messageId' in headers
        ? String(headers.messageId)
        : ''
    return new Promise((resolve) => {
      const onMessage = (raw: Buffer): void => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture reading the client's own ACK JSON.
        const ack = JSON.parse(raw.toString()) as {
          code: number
          headers: { messageId: string }
          data: string
        }
        if (ack.headers?.messageId === messageId) {
          ws.off('message', onMessage)
          resolve({ messageId, code: ack.code, data: ack.data, at: Date.now() })
        }
      }
      ws.on('message', onMessage)
      ws.send(JSON.stringify(frame))
    })
  }

  private attach(clientId: string, ws: WebSocket): void {
    const open = this.openSockets.get(clientId) ?? new Set<WebSocket>()
    open.add(ws)
    this.openSockets.set(clientId, open)
    ws.on('close', () => open.delete(ws))
    this.sockets.set(clientId, ws)
    this.connectCounts.set(clientId, (this.connectCounts.get(clientId) ?? 0) + 1)
    ws.on('message', (raw: Buffer) => {
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture reading the client's own ACK JSON.
        const ack = JSON.parse(raw.toString()) as {
          code: number
          headers: { messageId: string }
          data: string
        }
        this.acks.push({
          messageId: ack.headers.messageId,
          code: ack.code,
          data: ack.data,
          at: Date.now()
        })
      } catch {}
    })
    ws.on('close', () => {
      if (this.sockets.get(clientId) === ws) {
        this.sockets.delete(clientId)
      }
    })
    const waiting = this.waiters.get(clientId) ?? []
    this.waiters.delete(clientId)
    waiting.forEach((fn) => fn())
  }

  private json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }

  private handle(req: IncomingMessage, res: ServerResponse, raw: string): void {
    const url = new URL(req.url ?? '/', this.baseUrl)
    const path = url.pathname
    let body: Record<string, unknown> = {}
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture; request bodies are JSON objects.
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    } catch {}
    if (path === '/v1.0/oauth2/accessToken') {
      const app = this.apps.get(String(body.appKey))
      if (!app || app.clientSecret !== body.appSecret) {
        this.json(res, 400, { code: 'invalidClientIdOrSecret', message: 'invalid' })
        return
      }
      const token = `tok_${randomUUID()}`
      this.tokens.set(token, String(body.appKey))
      this.json(res, 200, { accessToken: token, expireIn: 7200 })
      return
    }
    if (path === '/v1.0/gateway/connections/open') {
      const app = this.apps.get(String(body.clientId))
      if (!app || app.clientSecret !== body.clientSecret) {
        this.json(res, 401, { code: 'authFailed', message: 'auth failed' })
        return
      }
      const ticket = `ticket+${randomUUID()}/=`
      this.tickets.set(ticket, String(body.clientId))
      this.json(res, 200, { endpoint: `ws://127.0.0.1:${this.port}/connect`, ticket })
      return
    }
    const token = String(req.headers['x-acs-dingtalk-access-token'] ?? '')
    if (!this.tokens.has(token)) {
      this.json(res, 400, { code: 'InvalidAuthentication', message: 'bad token' })
      return
    }
    this.ops.push({ method: req.method ?? 'GET', path, body })
    const isSend =
      path === '/v1.0/robot/oToMessages/batchSend' || path === '/v1.0/robot/groupMessages/send'
    if (isSend && ++this.sendCount === this.failSendNumber) {
      this.ops.pop()
      this.json(res, 500, { code: 'ServiceUnavailable' })
      return
    }
    if (isSend && this.failSends > 0) {
      this.failSends -= 1
      this.json(res, 500, { code: 'ServiceUnavailable' })
      return
    }
    if (
      (path === '/v1.0/card/streaming' ||
        (path === '/v1.0/card/instances' && req.method === 'PUT')) &&
      this.cardUpdateStatus !== 200
    ) {
      this.json(res, this.cardUpdateStatus, { code: 'param.cardNotFound' })
      return
    }
    if (path === '/v1.0/card/instances' && req.method === 'POST' && this.cardCreateDelayMs > 0) {
      setTimeout(() => this.json(res, 200, { success: true }), this.cardCreateDelayMs)
      return
    }
    if (path === '/v1.0/card/instances/deliver' && this.cardsFail) {
      this.json(res, 200, {
        success: true,
        result: [{ success: false, errorMsg: 'no permission' }]
      })
      return
    }
    this.json(res, 200, { success: true, processQueryKey: `pqk_${this.ops.length}`, result: [] })
  }
}
