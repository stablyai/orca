// A stand-in for WeCom's long-connection server: subscribes, answers pings and replies, and can push
// callbacks. Never reaches the network.
import { WebSocketServer, type WebSocket } from 'ws'
import {
  encodeWecomFrame,
  parseWecomFrame,
  type WeComFrame
} from '#shared/connector-bot-wecom-contract'

/** A Bot ID this server refuses, for the auth-failure path. */
export const REFUSED_BOT_ID = 'refused-bot'
export const REFUSED_ERRCODE = 60020

type Upload = {
  type: string
  filename: string
  totalSize: number
  totalChunks: number
  chunks: Map<number, Buffer>
  mediaId?: string
}

const fields = (value: unknown): Record<string, unknown> =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake server reads only the fields it scripts itself.
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const number = (value: unknown): number => (typeof value === 'number' ? value : 0)

export class FakeWeComServer {
  readonly server: WebSocketServer
  readonly url: string
  private socket: WebSocket | null = null
  /** Every frame the client sent after subscribing, in order. */
  readonly received: WeComFrame[] = []
  private acksPaused = false
  private sendAcksPaused = false
  private subscribeRefused = false
  private readonly uploads = new Map<string, Upload>()
  private uploadSeq = 0
  private uploadFinishRefused = false

  private constructor(server: WebSocketServer, port: number) {
    this.server = server
    this.url = `ws://127.0.0.1:${port}`
    server.on('connection', (socket) => {
      if (this.socket) {
        this.socket.close()
      }
      this.socket = socket
      socket.on('message', (raw) => {
        const frame = parseWecomFrame(raw.toString())
        if (!frame) {
          return
        }
        if (frame.cmd === 'aibot_subscribe') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake server reads only bot_id from subscribe bodies it scripts itself.
          const body = frame.body as { bot_id?: string } | undefined
          const refused = body?.bot_id === REFUSED_BOT_ID || this.subscribeRefused
          this.subscribeRefused = false
          this.answer(frame.headers.req_id, refused ? REFUSED_ERRCODE : 0)
          return
        }
        this.received.push(frame)
        if (this.acksPaused || (this.sendAcksPaused && frame.cmd === 'aibot_send_msg')) {
          return
        }
        const body = fields(frame.body)
        if (frame.cmd === 'aibot_upload_media_init') {
          const uploadId = `upload_${++this.uploadSeq}`
          this.uploads.set(uploadId, {
            type: text(body.type),
            filename: text(body.filename),
            totalSize: number(body.total_size),
            totalChunks: number(body.total_chunks),
            chunks: new Map()
          })
          this.answer(frame.headers.req_id, 0, { upload_id: uploadId })
          return
        }
        if (frame.cmd === 'aibot_upload_media_chunk') {
          const upload = this.uploads.get(text(body.upload_id))
          if (upload) {
            upload.chunks.set(
              number(body.chunk_index),
              Buffer.from(text(body.base64_data), 'base64')
            )
          }
          this.answer(frame.headers.req_id, upload ? 0 : 1)
          return
        }
        if (frame.cmd === 'aibot_upload_media_finish') {
          const upload = this.uploads.get(text(body.upload_id))
          if (upload && !this.uploadFinishRefused) {
            upload.mediaId = `media_${++this.uploadSeq}`
          }
          this.answer(
            frame.headers.req_id,
            upload && !this.uploadFinishRefused ? 0 : 1,
            upload && !this.uploadFinishRefused
              ? { type: upload.type, media_id: upload.mediaId, created_at: 'now' }
              : undefined
          )
          return
        }
        this.answer(frame.headers.req_id, 0)
      })
    })
  }

  static listen(): Promise<FakeWeComServer> {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    return new Promise((resolve) => {
      server.on('listening', () => {
        const address = server.address()
        const port = typeof address === 'object' && address ? address.port : 0
        resolve(new FakeWeComServer(server, port))
      })
    })
  }

  /** Withholds acknowledgements, so a client's reply has to time out. */
  pauseAcks(): void {
    this.acksPaused = true
  }

  /** Pushes a message callback to the client and returns the `req_id` it must be answered under. */
  pushCallback(body: Record<string, unknown>, reqId = `cb_${this.received.length}`): string {
    this.send(encodeWecomFrame('aibot_msg_callback', reqId, body))
    return reqId
  }

  /** Another client took the bot over. */
  pushDisconnectedEvent(): void {
    this.send(
      encodeWecomFrame('aibot_event_callback', 'evt_disconnected', {
        event: { eventtype: 'disconnected_event' }
      })
    )
  }

  send(raw: string): void {
    this.socket?.send(raw)
  }

  answer(reqId: string, errcode: number, body?: unknown): void {
    this.send(JSON.stringify({ headers: { req_id: reqId }, errcode, ...(body ? { body } : {}) }))
  }

  /** The frames the client sent, optionally of one command. */
  commands(cmd?: string): WeComFrame[] {
    return this.received.filter((frame) => !cmd || frame.cmd === cmd)
  }

  /** Makes the next subscribe refuse its credentials. */
  refuseSubscribe(): void {
    this.subscribeRefused = true
  }

  /** Lets a media message reach the server but withholds its acknowledgement. */
  pauseSendAcks(): void {
    this.sendAcksPaused = true
  }

  /** Makes the finish step refuse, to exercise the connector's failure path. */
  refuseUploadFinish(): void {
    this.uploadFinishRefused = true
  }

  /** What the three-step upload reassembled, in completion order. */
  uploadedMedia(): { type: string; filename: string; bytes: Buffer; mediaId: string }[] {
    return [...this.uploads.values()]
      .filter((upload) => upload.mediaId)
      .map((upload) => ({
        type: upload.type,
        filename: upload.filename,
        bytes: Buffer.concat(
          [...upload.chunks.entries()].sort(([a], [b]) => a - b).map(([, b]) => b)
        ),
        mediaId: upload.mediaId!
      }))
  }

  close(): Promise<void> {
    this.socket?.terminate()
    return new Promise((resolve) => this.server.close(() => resolve()))
  }
}
