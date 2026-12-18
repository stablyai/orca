// Ephemeral local HTTP + WebSocket fake Feishu/Lark server for offline CI tests.
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  handleFakeLarkHttp,
  readFakeRecord,
  type FakeLarkAppConfig,
  type FakeLarkEndpointOverride,
  type FakeLarkPushAck,
  type FakeLarkResource,
  type FakeLarkWsClientConfig,
  type RecordedMessageOp
} from './fake-lark-http'
import type { FakeLarkListMessagesRequest } from './fake-lark-messages'
import { decodePbbp2Frame, encodePbbp2Frame, type Pbbp2Frame } from '../lark-pbbp2'

export type {
  FakeLarkAppConfig,
  FakeLarkEndpointOverride,
  FakeLarkPushAck,
  FakeLarkWsClientConfig,
  RecordedMessageOp
} from './fake-lark-http'

export class FakeLarkServer {
  private readonly server: Server
  private readonly wss: WebSocketServer
  private readonly apps = new Map<string, FakeLarkAppConfig>()
  private readonly tokens = new Map<string, string>()
  private readonly resources = new Map<string, FakeLarkResource>()
  private readonly socketsByApp = new Map<string, WebSocket>()
  private readonly connectWaiters = new Map<string, (() => void)[]>()
  private readonly pendingAcks = new Map<
    string,
    { sentAt: number; resolve: (ack: FakeLarkPushAck) => void }
  >()
  private seqCounter = 1
  private msgCounter = 1
  private port = 0

  readonly ops: RecordedMessageOp[] = []
  readonly reactions: { messageId: string; emojiType: string }[] = []
  readonly deletedReactions: { messageId: string; reactionId: string }[] = []
  readonly uploads: { fileName: string; fileKey: string; fileType?: string }[] = []
  readonly imageUploads: { fileName: string; imageKey: string }[] = []
  readonly resourceRequests: { messageId: string; fileKey: string; type?: string }[] = []
  readonly connectCounts = new Map<string, number>()
  readonly pings: Pbbp2Frame[] = []
  readonly endpointOverrides: FakeLarkEndpointOverride[] = []
  readonly endpointCalls: { appId: string; locale?: string }[] = []
  readonly listMessagesRequests: FakeLarkListMessagesRequest[] = []
  readonly getMessageRequests: { appId: string; messageId: string; userIdType?: string }[] = []
  readonly chatMemberRequests: { appId: string; chatId: string }[] = []
  wsClientConfig: FakeLarkWsClientConfig = {
    PingInterval: 30,
    ReconnectCount: -1,
    ReconnectInterval: 0.1,
    ReconnectNonce: 0.02
  }
  pongConfig: FakeLarkWsClientConfig | null = null
  suppressPong = false

  constructor() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () =>
        handleFakeLarkHttp(
          {
            baseUrl: this.baseUrl,
            port: this.port,
            apps: this.apps,
            tokens: this.tokens,
            ops: this.ops,
            reactions: this.reactions,
            deletedReactions: this.deletedReactions,
            uploads: this.uploads,
            imageUploads: this.imageUploads,
            resources: this.resources,
            resourceRequests: this.resourceRequests,
            nextMessageId: (prefix) => `${prefix}_${this.msgCounter++}`,
            wsClientConfig: this.wsClientConfig,
            endpointOverrides: this.endpointOverrides,
            endpointCalls: this.endpointCalls,
            listMessagesRequests: this.listMessagesRequests,
            getMessageRequests: this.getMessageRequests,
            chatMemberRequests: this.chatMemberRequests
          },
          req,
          Buffer.concat(chunks).toString('utf-8'),
          res
        )
      )
    })
    this.wss = new WebSocketServer({ server: this.server, path: '/ws' })
    this.wss.on('connection', (socket, req) => this.handleWsConnection(socket, req))
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`
  }
  registerApp = (config: FakeLarkAppConfig): void => void this.apps.set(config.appId, config)
  addResource = (messageId: string, fileKey: string, resource: FakeLarkResource): void =>
    void this.resources.set(`${messageId}:${fileKey}`, resource)

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    const addr = this.server.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('Expected TCP address')
    }
    this.port = (addr satisfies AddressInfo).port
    return this.baseUrl
  }

  async close(): Promise<void> {
    this.wss.clients.forEach((client) => client.terminate())
    this.server.closeAllConnections?.()
    await new Promise<void>((r) => this.wss.close(() => r()))
    await new Promise<void>((r) => this.server.close(() => r()))
  }

  waitForClient(appId: string, timeoutMs = 5_000): Promise<void> {
    const existing = this.socketsByApp.get(appId)
    if (existing && existing.readyState === existing.OPEN) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for WS client ${appId}`)),
        timeoutMs
      )
      timer.unref?.()
      const waiters = this.connectWaiters.get(appId) ?? []
      waiters.push(() => {
        clearTimeout(timer)
        resolve()
      })
      this.connectWaiters.set(appId, waiters)
    })
  }

  forceDisconnect(appId: string, code = 1006): void {
    const socket = this.socketsByApp.get(appId)
    if (socket) {
      this.socketsByApp.delete(appId)
      void (code === 1006 ? socket.terminate() : socket.close(code))
    }
  }

  sendRawFrame(appId: string, bytes: Buffer): void {
    const socket = this.socketsByApp.get(appId)
    if (!socket || socket.readyState !== socket.OPEN) {
      throw new Error(`No open WS connection for ${appId}`)
    }
    socket.send(bytes)
  }

  pushEvent(
    appId: string,
    eventType: string,
    eventPayload: Record<string, unknown>,
    options: {
      eventId?: string
      timeoutMs?: number
      chunks?: number
      reverseOrder?: boolean
      seqId?: bigint
      logId?: bigint
      payloadEncoding?: string
      payloadType?: string
    } = {}
  ): Promise<FakeLarkPushAck> {
    const socket = this.socketsByApp.get(appId)
    if (!socket || socket.readyState !== socket.OPEN) {
      return Promise.reject(new Error(`No open WS connection for ${appId}`))
    }
    const seqCounter = this.seqCounter++
    const seqId = options.seqId ?? BigInt(seqCounter)
    const logId = options.logId ?? BigInt(seqCounter)
    const messageId = `ws_frame_${seqCounter}`
    const envelope = {
      schema: '2.0',
      header: {
        event_id: options.eventId ?? `evt_${seqCounter}`,
        event_type: eventType,
        app_id: appId,
        create_time: String(Date.now()),
        token: 'fake_verify_token',
        tenant_key: 'fake_tenant'
      },
      event: eventPayload
    }
    const payloadBytes = Buffer.from(JSON.stringify(envelope), 'utf-8')
    const chunkCount = options.chunks ?? 1
    if (!Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > 1024) {
      return Promise.reject(new RangeError(`Invalid chunks count: ${chunkCount}`))
    }
    const chunkSize = Math.ceil(payloadBytes.byteLength / chunkCount)
    const parts: { seq: number; bytes: Buffer }[] = []
    for (let i = 0; i < chunkCount; i++) {
      parts.push({
        seq: i,
        bytes: payloadBytes.subarray(
          i * chunkSize,
          Math.min((i + 1) * chunkSize, payloadBytes.byteLength)
        )
      })
    }
    if (options.reverseOrder) {
      parts.reverse()
    }
    const frames = parts.map((part) =>
      encodePbbp2Frame({
        seqId,
        logId,
        service: 1,
        method: 1,
        headers: [
          { key: 'type', value: 'event' },
          { key: 'message_id', value: messageId },
          { key: 'sum', value: String(chunkCount) },
          { key: 'seq', value: String(part.seq) },
          { key: 'trace_id', value: `trace_${seqCounter}` }
        ],
        ...(options.payloadEncoding !== undefined
          ? { payloadEncoding: options.payloadEncoding }
          : {}),
        ...(options.payloadType !== undefined ? { payloadType: options.payloadType } : {}),
        payload: part.bytes
      })
    )

    return new Promise<FakeLarkPushAck>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingAcks.delete(messageId)
        reject(new Error(`Timed out waiting for ACK of ${eventType} (${messageId})`))
      }, options.timeoutMs ?? 5_000)
      timer.unref?.()
      this.pendingAcks.set(messageId, {
        sentAt: Date.now(),
        resolve: (ack) => {
          clearTimeout(timer)
          resolve(ack)
        }
      })
      for (const frame of frames) {
        socket.send(frame)
      }
    })
  }

  private handleWsConnection(socket: WebSocket, req: IncomingMessage): void {
    const appId = new URL(req.url ?? '/ws', this.baseUrl).searchParams.get('app_id') ?? ''
    if (appId) {
      this.socketsByApp.set(appId, socket)
      this.connectCounts.set(appId, (this.connectCounts.get(appId) ?? 0) + 1)
      const waiters = this.connectWaiters.get(appId) ?? []
      this.connectWaiters.delete(appId)
      waiters.forEach((fn) => fn())
    }
    socket.on('close', () => {
      if (this.socketsByApp.get(appId) === socket) {
        this.socketsByApp.delete(appId)
      }
    })
    socket.on('message', (raw) => {
      const frame = decodePbbp2Frame(Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw)))
      const headers = Object.fromEntries(frame.headers.map((h) => [h.key, h.value]))
      if (frame.method === 0 && headers.type === 'ping') {
        this.pings.push(frame)
        if (!this.suppressPong) {
          socket.send(
            encodePbbp2Frame({
              seqId: frame.seqId,
              logId: frame.logId,
              service: frame.service,
              method: 0,
              headers: [{ key: 'type', value: 'pong' }],
              payload: Buffer.from(JSON.stringify(this.pongConfig ?? this.wsClientConfig), 'utf-8')
            })
          )
        }
        return
      }
      if (frame.method === 1 && headers.message_id) {
        const pending = this.pendingAcks.get(headers.message_id)
        if (!pending) {
          return
        }
        this.pendingAcks.delete(headers.message_id)
        const resp = frame.payload ? readFakeRecord(frame.payload.toString('utf-8')) : {}
        const ackCode = typeof resp.code === 'number' ? resp.code : 0
        let ackData: unknown = undefined
        if (typeof resp.data === 'string' && resp.data.length > 0) {
          try {
            ackData = JSON.parse(Buffer.from(resp.data, 'base64').toString('utf-8'))
          } catch {}
        }
        pending.resolve({
          ackCode,
          ackData,
          latencyMs: Date.now() - pending.sentAt,
          bizRt: headers.biz_rt,
          seqId: frame.seqId,
          logId: frame.logId,
          payloadEncoding: frame.payloadEncoding,
          payloadType: frame.payloadType
        })
      }
    })
  }
}
