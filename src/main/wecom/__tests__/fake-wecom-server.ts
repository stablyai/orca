// A local stand-in for the WeCom long-connection endpoint: real frames, no network beyond loopback.
import { vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'

export type FakeFrame = {
  cmd?: string
  headers: { req_id: string }
  body?: Record<string, unknown>
  errcode?: number
  errmsg?: string
}

/** What the stand-in does with one reply frame: acknowledge it, refuse it, or stay silent. */
export type FakeReplyVerdict = 'ack' | 'refuse' | 'ignore'

/** A field of a frame body, read without a cast: these frames are plain JSON. */
function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  return Object.entries(value).find(([name]) => name === key)?.[1]
}

export type FakeWeComConnection = {
  socket: WebSocket
  /** Every frame this client sent, in order. */
  received: FakeFrame[]
  /** The BotID/Secret the client subscribed with. */
  subscribeBody: Record<string, unknown>[]
}

export type FakeWeComServer = {
  url: string
  connections: FakeWeComConnection[]
  /** Refuse every subscribe with this errcode, e.g. a wrong Secret. */
  refuseSubscribeWith: (errcode: number | null) => void
  /** A user message on the given connection, answered through the same `req_id`. */
  pushMessage: (connection: FakeWeComConnection, body: Record<string, unknown>) => { reqId: string }
  pushEvent: (
    connection: FakeWeComConnection,
    eventtype: string,
    body?: Record<string, unknown>
  ) => { reqId: string }
  /** Refuse the next reply frames with this errcode; null acks them. */
  refuseRepliesWith: (errcode: number | null) => void
  /** Decide each reply frame's receipt; null returns to the default ack/refuse switch. */
  setReplyPolicy: (policy: ((frame: FakeFrame) => FakeReplyVerdict) | null) => void
  /** Keep every placeholder frame unacknowledged until `releaseHeldReplies`, like a slow platform. */
  holdPlaceholders: () => void
  /** Acknowledge the placeholders held so far, now. */
  releaseHeldReplies: () => void
  replies: FakeFrame[]
  close: () => Promise<void>
}

export async function startFakeWeComServer(): Promise<FakeWeComServer> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  const connections: FakeWeComConnection[] = []
  const replies: FakeFrame[] = []
  let subscribeErrcode: number | null = null
  let replyErrcode: number | null = null
  let replyPolicy: ((frame: FakeFrame) => FakeReplyVerdict) | null = null
  let holdingPlaceholders = false
  const heldReplies: { socket: WebSocket; frame: FakeFrame }[] = []
  let reqSeq = 0
  const nextReqId = (prefix: string): string => `${prefix}_${(reqSeq += 1)}`

  server.on('connection', (socket) => {
    const connection: FakeWeComConnection = { socket, received: [], subscribeBody: [] }
    connections.push(connection)
    socket.on('message', (raw) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the client only ever sends this frame shape.
      const frame = JSON.parse(raw.toString()) as FakeFrame
      connection.received.push(frame)
      if (frame.cmd === 'aibot_subscribe') {
        connection.subscribeBody.push(frame.body ?? {})
        socket.send(
          JSON.stringify(
            subscribeErrcode === null
              ? { headers: { req_id: frame.headers.req_id }, errcode: 0, errmsg: 'ok' }
              : {
                  headers: { req_id: frame.headers.req_id },
                  errcode: subscribeErrcode,
                  errmsg: 'refused'
                }
          )
        )
        return
      }
      if (frame.cmd === 'ping') {
        socket.send(
          JSON.stringify({ headers: { req_id: frame.headers.req_id }, errcode: 0, errmsg: 'ok' })
        )
        return
      }
      if (frame.cmd === 'aibot_respond_msg' || frame.cmd === 'aibot_send_msg') {
        replies.push(frame)
        const isPlaceholder = fieldOf(fieldOf(frame.body, 'stream'), 'finish') === false
        if (holdingPlaceholders && isPlaceholder) {
          heldReplies.push({ socket, frame })
          return
        }
        const verdict = replyPolicy?.(frame) ?? (replyErrcode === null ? 'ack' : 'refuse')
        if (verdict === 'ignore') {
          return
        }
        socket.send(
          JSON.stringify(
            verdict === 'ack'
              ? { headers: { req_id: frame.headers.req_id }, errcode: 0, errmsg: 'ok' }
              : { headers: { req_id: frame.headers.req_id }, errcode: 40001, errmsg: 'no' }
          )
        )
      }
    })
  })

  await new Promise<void>((resolve) => server.once('listening', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0

  return {
    url: `ws://127.0.0.1:${port}`,
    connections,
    replies,
    refuseSubscribeWith: (errcode) => {
      subscribeErrcode = errcode
    },
    refuseRepliesWith: (errcode) => {
      replyErrcode = errcode
    },
    setReplyPolicy: (policy) => {
      replyPolicy = policy
    },
    holdPlaceholders: () => {
      holdingPlaceholders = true
    },
    releaseHeldReplies: () => {
      holdingPlaceholders = false
      for (const { socket, frame } of heldReplies.splice(0)) {
        socket.send(
          JSON.stringify({ headers: { req_id: frame.headers.req_id }, errcode: 0, errmsg: 'ok' })
        )
      }
    },
    pushMessage: (connection, body) => {
      const reqId = nextReqId('callback')
      connection.socket.send(
        JSON.stringify({ cmd: 'aibot_msg_callback', headers: { req_id: reqId }, body })
      )
      return { reqId }
    },
    pushEvent: (connection, eventtype, body = {}) => {
      const reqId = nextReqId('event')
      connection.socket.send(
        JSON.stringify({
          cmd: 'aibot_event_callback',
          headers: { req_id: reqId },
          body: {
            msgid: `event_${reqSeq}`,
            msgtype: 'event',
            ...body,
            event: { eventtype }
          }
        })
      )
      return { reqId }
    },
    close: async () => {
      for (const connection of connections) {
        connection.socket.terminate()
      }
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

/** Vitest's own condition polling, so no test sleeps on the wall clock itself. */
export async function waitFor(
  assertion: () => boolean | Promise<boolean>,
  timeoutMs = 2_000
): Promise<void> {
  await vi.waitFor(
    async () => {
      if (!(await assertion())) {
        throw new Error('not yet')
      }
    },
    { timeout: timeoutMs, interval: 5 }
  )
}
