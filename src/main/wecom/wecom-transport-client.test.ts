import { createCipheriv } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import WebSocket, { WebSocketServer, type RawData } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WeComConnectionState } from '#shared/connector-bot-wecom-contract'
import type { WeComRespondBody } from './wecom-protocol'
import { createWeComTransport } from './wecom-transport-client'
import {
  WeComApiError,
  type WeComTransport,
  type WeComTransportCallbacks,
  type WeComTransportOptions
} from './wecom-transport'
import { decryptWeComFile } from './wecom-crypto'
import { downloadWeComFile } from './wecom-transport-media'
import { isAllowedWeComWsUrl } from '#shared/connector-bot-wecom-contract'
import { BotWeComConnect } from '#shared/rpc-contract/bots-connector-setup-params'

type Frame = {
  cmd?: string
  headers?: { req_id?: string }
  body?: Record<string, unknown>
  errcode?: number
  errmsg?: string
}

type FakeServer = {
  url: string
  wss: WebSocketServer
  sockets: Set<WebSocket>
  frames: Frame[]
  onCustomFrame?: (frame: Frame, ws: WebSocket, socketIndex: number) => boolean
  socketCount: () => number
  push: (frame: Frame) => void
  close: () => Promise<void>
}

function encryptWeCom32(plain: Buffer, key: Buffer): Buffer {
  const padLen = 32 - (plain.length % 32)
  const padded = Buffer.concat([plain, Buffer.alloc(padLen, padLen)])
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(padded), cipher.final()])
}

async function startFakeServer(
  onCustom?: (frame: Frame, ws: WebSocket, send: (f: Frame) => void) => boolean | void
): Promise<FakeServer> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  const sockets = new Set<WebSocket>()
  const frames: Frame[] = []
  let socketSeq = 0

  const server: FakeServer = {
    url: '',
    wss,
    sockets,
    frames,
    socketCount: () => sockets.size,
    push: (frame) => {
      for (const ws of sockets) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(frame))
        }
      }
    },
    close: async () => {
      for (const ws of sockets) {
        ws.terminate()
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()))
    }
  }

  wss.on('connection', (ws) => {
    sockets.add(ws)
    const socketIndex = ++socketSeq
    const send = (f: Frame): void => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(f))
      }
    }
    ws.on('error', () => {})
    ws.on('message', (raw: RawData) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: JSON.parse result validated by the test assertions that immediately read it
      const frame = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)) as Frame
      frames.push(frame)
      if (server.onCustomFrame?.(frame, ws, socketIndex)) {
        return
      }
      if (onCustom?.(frame, ws, send)) {
        return
      }
      if (frame.cmd) {
        send({ headers: { req_id: frame.headers?.req_id }, errcode: 0, body: {} })
      }
    })
  })

  await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listening net.Server/ws.Server address is a TCP AddressInfo with a port number
  server.url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`
  return server
}

async function waitFor(cond: () => boolean, timeoutMs = 20_000): Promise<void> {
  await vi.waitFor(() => expect(cond()).toBe(true), { timeout: timeoutMs, interval: 15 })
}

describe('WeComTransportClient', () => {
  const servers: FakeServer[] = []
  const clients: WeComTransport[] = []
  const httpServers: http.Server[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const client of clients.splice(0)) {
      client.disconnect()
    }
    await Promise.all(servers.splice(0).map((server) => server.close()))
    await Promise.all(
      httpServers.splice(0).map((srv) => new Promise<void>((resolve) => srv.close(() => resolve())))
    )
  })

  function makeClient(
    url: string,
    overrides: Partial<WeComTransportOptions> = {},
    callbackOverrides: Partial<WeComTransportCallbacks> = {}
  ): {
    client: WeComTransport
    states: WeComConnectionState[]
    ready: ReturnType<typeof vi.fn>
    onMessage: ReturnType<typeof vi.fn>
    onEvent: ReturnType<typeof vi.fn>
    onKicked: ReturnType<typeof vi.fn>
    onAuthError: ReturnType<typeof vi.fn>
  } {
    const states: WeComConnectionState[] = []
    const ready = vi.fn()
    const onMessage = vi.fn()
    const onEvent = vi.fn()
    const onKicked = vi.fn()
    const onAuthError = vi.fn()
    const client = createWeComTransport(
      {
        botId: 'bot_test_1',
        secret: 'super_secret_value',
        wsUrl: url,
        reconnectBaseDelayMs: 40,
        reconnectMaxDelayMs: 400,
        heartbeatIntervalMs: 5_000,
        replyAckTimeoutMs: 1_000,
        ...overrides
      },
      {
        onReady: () => {
          ready()
        },
        onMessage,
        onEvent,
        onKickedByPeer: onKicked,
        onStateChange: (state) => {
          states.push(state)
        },
        onAuthError,
        ...callbackOverrides
      }
    )
    clients.push(client)
    return { client, states, ready, onMessage, onEvent, onKicked, onAuthError }
  }

  it('authenticates via aibot_subscribe, dispatches callbacks, and merges sendMsg chatid/chat_type', async () => {
    const server = await startFakeServer()
    servers.push(server)
    const { client, ready, onMessage, onEvent, states } = makeClient(server.url)
    client.connect()

    await waitFor(() => ready.mock.calls.length === 1)
    expect(states).toContain('connecting')
    expect(states.at(-1)).toBe('connected')
    expect(client.state).toBe('connected')

    const subscribe = server.frames.find((f) => f.cmd === 'aibot_subscribe')!
    expect(subscribe.headers?.req_id).toMatch(/^aibot_subscribe_/)
    expect(subscribe.body).toMatchObject({ bot_id: 'bot_test_1', secret: 'super_secret_value' })

    server.push({
      cmd: 'aibot_msg_callback',
      headers: { req_id: 'cb_req_42' },
      body: { msgid: 'm1', msgtype: 'text', text: { content: 'hello' } }
    })
    server.push({
      cmd: 'aibot_event_callback',
      headers: { req_id: 'ev_req_1' },
      body: { event: { eventtype: 'enter_chat' } }
    })
    await waitFor(() => onMessage.mock.calls.length === 1 && onEvent.mock.calls.length === 1)
    expect(onMessage.mock.calls[0]?.[1]).toBe('cb_req_42')
    expect(onEvent.mock.calls[0]?.[1]).toBe('ev_req_1')

    const sendPromise = client.sendMsg('chat_123', 2, {
      msgtype: 'markdown',
      markdown: { content: 'markdown body' }
    })
    await sendPromise
    const sent = server.frames.find((f) => f.cmd === 'aibot_send_msg')!
    expect(sent.headers?.req_id).toMatch(/^aibot_send_msg_/)
    expect(sent.body).toEqual({
      chatid: 'chat_123',
      chat_type: 2,
      msgtype: 'markdown',
      markdown: { content: 'markdown body' }
    })

    // Idempotent connect while running must not open another socket.
    client.connect()
    // ast-grep-ignore: test-no-real-time-wait -- negative assertion that an extra connect() does not open a second WebSocket
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(server.sockets.size).toBe(1)
  })

  it('surfaces auth failure with WeCom errcode, enters auth_error, and reconnectNow recovers', async () => {
    let rejectAuth = true
    const server = await startFakeServer((frame, _ws, send) => {
      if (frame.cmd === 'aibot_subscribe') {
        if (rejectAuth) {
          send({
            headers: { req_id: frame.headers?.req_id },
            errcode: 40001,
            errmsg: 'invalid secret'
          })
        } else {
          send({ headers: { req_id: frame.headers?.req_id }, errcode: 0 })
        }
        return true
      }
      return false
    })
    servers.push(server)
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { client, onAuthError } = makeClient(server.url)
    client.connect()
    await waitFor(() => onAuthError.mock.calls.length === 1)
    expect(onAuthError.mock.calls[0]).toEqual([40001, 'invalid secret'])
    expect(client.state).toBe('auth_error')

    rejectAuth = false
    client.reconnectNow()
    await waitFor(() => client.state === 'connected')
    expect(onAuthError).toHaveBeenCalledTimes(1)
  })

  it('keeps connection alive on heartbeat pong, reconnects after missed pongs', async () => {
    let autoPong = true
    const server = await startFakeServer((frame, _ws, send) => {
      if (frame.cmd === 'ping') {
        if (autoPong) {
          send({ headers: { req_id: frame.headers?.req_id }, errcode: 0 })
        }
        return true
      }
      return false
    })
    servers.push(server)
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { client, ready } = makeClient(server.url, { heartbeatIntervalMs: 200 })
    client.connect()
    await waitFor(() => ready.mock.calls.length === 1)
    await waitFor(() => server.frames.filter((f) => f.cmd === 'ping').length >= 3)
    expect(ready.mock.calls.length).toBe(1)
    expect(client.state).toBe('connected')

    // Stop answering pings: once the 3x silence window elapses the client re-subscribes.
    autoPong = false
    await waitFor(() => ready.mock.calls.length >= 2)
    expect(client.state).toBe('connected')
  })

  it('business frames from server reset missed-ping counter even without pong', async () => {
    const server = await startFakeServer((frame, _ws, send) => {
      if (frame.cmd === 'ping') {
        send({
          cmd: 'aibot_event_callback',
          headers: { req_id: 'ev_keepalive' },
          body: { event: { eventtype: 'heartbeat_ok' } }
        })
        return true
      }
      return false
    })
    servers.push(server)

    const { client, ready, onEvent } = makeClient(server.url, { heartbeatIntervalMs: 100 })
    client.connect()
    await waitFor(() => ready.mock.calls.length === 1)
    await vi.waitFor(() => expect(onEvent.mock.calls.length).toBeGreaterThanOrEqual(4), {
      timeout: 5_000,
      interval: 20
    })
    expect(client.state).toBe('connected')
    expect(ready).toHaveBeenCalledTimes(1)
  })

  it('pauses on disconnected_event without reconnecting, then reconnectNow clears paused latch', async () => {
    const server = await startFakeServer()
    servers.push(server)
    const { client, ready, onKicked, onEvent, states } = makeClient(server.url, {
      reconnectBaseDelayMs: 20
    })
    client.connect()
    await waitFor(() => ready.mock.calls.length === 1)

    server.push({
      cmd: 'aibot_event_callback',
      headers: { req_id: 'kick_1' },
      body: { event: { eventtype: 'disconnected_event' } }
    })
    await waitFor(() => onKicked.mock.calls.length === 1)
    expect(client.state).toBe('paused')
    expect(states).toContain('paused')
    expect(onEvent).not.toHaveBeenCalled()

    // ast-grep-ignore: test-no-real-time-wait -- negative assertion that kicked client does not auto-reconnect
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(ready).toHaveBeenCalledTimes(1)
    expect(client.state).toBe('paused')
    expect(server.frames.filter((f) => f.cmd === 'aibot_subscribe')).toHaveLength(1)

    client.reconnectNow()
    await waitFor(() => ready.mock.calls.length === 2)
    expect(client.state).toBe('connected')
  })

  function streamContent(frame: Frame): string {
    const stream = frame.body?.stream
    if (
      stream &&
      typeof stream === 'object' &&
      'content' in stream &&
      typeof stream.content === 'string'
    ) {
      return stream.content
    }
    return ''
  }

  it('serializes multiple respondMsg calls sharing the same callback req_id and matches acks in order', async () => {
    const heldAcks: (() => void)[] = []
    const streamFrames: string[] = []
    const server = await startFakeServer((frame, _ws, send) => {
      if (frame.cmd === 'aibot_respond_msg') {
        streamFrames.push(streamContent(frame))
        heldAcks.push(() => send({ headers: { req_id: frame.headers?.req_id }, errcode: 0 }))
        return true
      }
      return false
    })
    servers.push(server)

    const { client, ready } = makeClient(server.url, { replyAckTimeoutMs: 30_000 })
    client.connect()
    await waitFor(() => ready.mock.calls.length === 1)

    const body = (content: string): WeComRespondBody => ({
      msgtype: 'stream',
      stream: { id: 's1', content }
    })
    const p1 = client.respondMsg('cb_shared', body('part-1'))
    const p2 = client.respondMsg('cb_shared', body('part-2'))
    const p3 = client.respondMsg('cb_shared', body('part-3'))
    const order: string[] = []
    void p1.then(
      () => order.push('done-1'),
      () => undefined
    )
    void p2.then(
      () => order.push('done-2'),
      () => undefined
    )
    void p3.then(
      () => order.push('done-3'),
      () => undefined
    )

    // ast-grep-ignore: test-no-real-time-wait -- assert strict serial send: part-2 must not be written before part-1 ack arrives
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(streamFrames).toEqual(['part-1'])

    heldAcks.shift()?.()
    await waitFor(() => streamFrames.length === 2)
    expect(streamFrames).toEqual(['part-1', 'part-2'])

    heldAcks.shift()?.()
    await waitFor(() => streamFrames.length === 3)
    expect(streamFrames).toEqual(['part-1', 'part-2', 'part-3'])

    heldAcks.shift()?.()
    await Promise.all([p1, p2, p3])
    expect(order).toEqual(['done-1', 'done-2', 'done-3'])
  })

  it('rejects respondMsg on non-zero errcode with WeComApiError and aborts same-req_id queue after timeout', async () => {
    const server = await startFakeServer((frame, _ws, send) => {
      if (frame.cmd === 'aibot_respond_msg') {
        const content = streamContent(frame)
        if (content === 'bad') {
          send({ headers: { req_id: frame.headers?.req_id }, errcode: 50001, errmsg: 'bad stream' })
        } else if (content !== 'hang') {
          send({ headers: { req_id: frame.headers?.req_id }, errcode: 0, body: {} })
        }
        return true
      }
      return false
    })
    servers.push(server)

    const { client, ready } = makeClient(server.url, { replyAckTimeoutMs: 120 })
    client.connect()
    await waitFor(() => ready.mock.calls.length === 1)

    const streamBody = (content: string): WeComRespondBody => ({
      msgtype: 'stream',
      stream: { id: 's1', content }
    })

    const badPromise = client.respondMsg('cb_a', streamBody('bad'))
    await expect(badPromise).rejects.toMatchObject({
      name: 'WeComApiError',
      errcode: 50001,
      errmsg: 'bad stream'
    })
    await expect(badPromise).rejects.toBeInstanceOf(WeComApiError)

    const hangPromise = client.respondMsg('cb_b', streamBody('hang'))
    const afterPromise = client.respondMsg('cb_b', streamBody('after'))
    await expect(hangPromise).rejects.toBeInstanceOf(WeComApiError)
    await expect(afterPromise).rejects.toBeInstanceOf(WeComApiError)
    await expect(client.respondMsg('cb_c', streamBody('fresh'))).resolves.toBeUndefined()
  })

  it('uploads multi-chunk media with bounded concurrency and per-chunk retry, returning media_id', async () => {
    const CHUNK = 512 * 1024
    const active = new Set<number>()
    const attempts = new Map<number, number>()
    let maxConcurrent = 0
    const initBodies: Record<string, unknown>[] = []

    const server = await startFakeServer()
    servers.push(server)
    server.onCustomFrame = (frame, _ws, _idx) => {
      const reqId = frame.headers?.req_id
      const wsSend = (f: Frame): void => {
        for (const ws of server.sockets) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(f))
          }
        }
      }
      if (frame.cmd === 'aibot_upload_media_init') {
        initBodies.push(frame.body ?? {})
        wsSend({ headers: { req_id: reqId }, errcode: 0, body: { upload_id: 'up_123' } })
        return true
      }
      if (frame.cmd === 'aibot_upload_media_chunk') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: upload_media_chunk frame sent by our test client always carries numeric chunk_index
        const index = frame.body?.chunk_index as number
        const count = (attempts.get(index) ?? 0) + 1
        attempts.set(index, count)
        active.add(index)
        maxConcurrent = Math.max(maxConcurrent, active.size)
        setTimeout(() => {
          active.delete(index)
          if (index === 1 && count <= 2) {
            wsSend({ headers: { req_id: reqId }, errcode: 500, errmsg: 'retry me' })
          } else {
            wsSend({ headers: { req_id: reqId }, errcode: 0, body: {} })
          }
        }, 30)
        return true
      }
      if (frame.cmd === 'aibot_upload_media_finish') {
        wsSend({ headers: { req_id: reqId }, errcode: 0, body: { media_id: 'media_abc' } })
        return true
      }
      return false
    }

    const { client, ready } = makeClient(server.url)
    client.connect()
    await waitFor(() => ready.mock.calls.length === 1)

    // 12 chunks -> limit 2, also exercises >10 branch.
    const data = Buffer.alloc(11 * CHUNK + 1234, 0x5a)
    const mediaId = await client.uploadMedia(data, 'file', 'report.bin')
    expect(mediaId).toBe('media_abc')
    expect(initBodies).toHaveLength(1)
    expect(initBodies[0]).toMatchObject({
      type: 'file',
      filename: 'report.bin',
      total_size: data.length,
      total_chunks: 12
    })
    expect(maxConcurrent).toBeLessThanOrEqual(2)
    expect(maxConcurrent).toBeGreaterThanOrEqual(1)
    expect(attempts.get(1)).toBe(3)
    expect(attempts.size).toBe(12)
    expect(attempts.get(0)).toBe(1)

    // <=4 chunks branch allows up to 4 concurrent chunks.
    maxConcurrent = 0
    active.clear()
    const smallData = Buffer.alloc(4 * CHUNK - 10, 0x11)
    await client.uploadMedia(smallData, 'image', 'pic.png')
    expect(maxConcurrent).toBeLessThanOrEqual(4)
    expect(maxConcurrent).toBeGreaterThanOrEqual(2)

    // Over 100 chunks rejects without sending init.
    await expect(client.uploadMedia(Buffer.alloc(101 * CHUNK), 'file', 'huge.bin')).rejects.toThrow(
      /max 100/i
    )
    expect(initBodies).toHaveLength(2)
  })

  it('throws WeComApiError when upload finish lacks media_id', async () => {
    const server = await startFakeServer((frame, _ws, send) => {
      const reqId = frame.headers?.req_id
      if (frame.cmd === 'aibot_upload_media_init') {
        send({ headers: { req_id: reqId }, errcode: 0, body: { upload_id: 'u1' } })
      } else if (frame.cmd) {
        send({ headers: { req_id: reqId }, errcode: 0, body: {} })
      }
      return true
    })
    servers.push(server)
    const { client, ready } = makeClient(server.url)
    client.connect()
    await waitFor(() => ready.mock.calls.length === 1)
    await expect(client.uploadMedia(Buffer.from('abc'), 'image', 'a.png')).rejects.toBeInstanceOf(
      WeComApiError
    )
  })

  it('downloads and decrypts files over http and rejects non-http URLs or HTTP errors', async () => {
    const key = Buffer.alloc(32, 7)
    const keyB64 = key.toString('base64')
    const plain = Buffer.from('WeCom encrypted file content 0123456789', 'utf8')
    const encrypted = encryptWeCom32(plain, key)
    expect(decryptWeComFile(encrypted, keyB64).equals(plain)).toBe(true)

    const httpSrv = http.createServer((req, res) => {
      if (req.url === '/ok') {
        res.writeHead(200)
        res.end(encrypted)
      } else {
        res.writeHead(404)
        res.end('not found')
      }
    })
    httpServers.push(httpSrv)
    await new Promise<void>((resolve) => httpSrv.listen(0, '127.0.0.1', () => resolve()))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listening net.Server/ws.Server address is a TCP AddressInfo with a port number
    const port = (httpSrv.address() as AddressInfo).port

    const server = await startFakeServer()
    servers.push(server)
    const { client } = makeClient(server.url)

    const downloaded = await client.downloadFile(`http://127.0.0.1:${port}/ok`, keyB64)
    expect(downloaded.equals(plain)).toBe(true)

    await expect(client.downloadFile(`http://127.0.0.1:${port}/missing`, keyB64)).rejects.toThrow(
      /404/
    )
    await expect(client.downloadFile('ftp://example.com/a', keyB64)).rejects.toThrow(/protocol/i)
  })

  it('disconnect rejects in-flight and queued requests and prevents reconnect', async () => {
    const server = await startFakeServer((frame, _ws, send) => {
      if (frame.cmd === 'aibot_subscribe' || frame.cmd === 'ping') {
        send({ headers: { req_id: frame.headers?.req_id }, errcode: 0 })
      }
      return true
    })
    servers.push(server)
    const { client, ready } = makeClient(server.url, { reconnectBaseDelayMs: 20 })
    client.connect()
    await waitFor(() => ready.mock.calls.length >= 1)

    const results = Promise.allSettled([
      client.respondMsg('cb1', { msgtype: 'markdown', markdown: { content: 'x' } }),
      client.respondMsg('cb2', { msgtype: 'markdown', markdown: { content: 'y' } })
    ])
    // Wait until both respond frames are in-flight on the socket before disconnecting.
    await vi.waitFor(
      () => expect(server.frames.filter((f) => f.cmd === 'aibot_respond_msg')).toHaveLength(2),
      { timeout: 5_000, interval: 5 }
    )
    client.disconnect()
    const settled = await results
    expect(settled.map((s) => s.status)).toEqual(['rejected', 'rejected'])
    expect(client.state).toBe('disconnected')

    // ast-grep-ignore: test-no-real-time-wait -- negative assertion that disconnected client does not reconnect
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(server.frames.filter((f) => f.cmd === 'aibot_subscribe')).toHaveLength(1)
  })

  it('refuses non-loopback plaintext ws:// endpoints before any Secret frame is sent, while allowing loopback ws and wss', () => {
    expect(isAllowedWeComWsUrl('ws://192.0.2.10/ws')).toBe(false)
    expect(isAllowedWeComWsUrl('http://openws.work.weixin.qq.com')).toBe(false)
    expect(isAllowedWeComWsUrl('ws://127.0.0.1:1234/ws')).toBe(true)
    expect(isAllowedWeComWsUrl('ws://localhost:1234/ws')).toBe(true)
    expect(isAllowedWeComWsUrl('wss://openws.work.weixin.qq.com')).toBe(true)
    expect(
      BotWeComConnect.safeParse({
        botId: 'b1',
        botWid: 'ww1',
        secret: 's',
        wsUrl: 'ws://public.example.com/ws'
      }).success
    ).toBe(false)
    expect(() => makeClient('ws://192.0.2.10/ws')).toThrow('wecom_insecure_ws_url')
  })

  it('enforces download byte limit while reading a chunked body without Content-Length and cancels the reader', async () => {
    let pulled = 0
    let cancelled = false
    const chunk = new Uint8Array(16 * 1024)
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1
        if (pulled > 16) {
          controller.close()
          return
        }
        controller.enqueue(chunk)
      },
      cancel() {
        cancelled = true
      }
    })
    vi.stubGlobal('fetch', async () => new Response(stream, { status: 200 }))
    try {
      await expect(
        downloadWeComFile(
          'https://example.com/big-chunked',
          Buffer.alloc(32, 1).toString('base64'),
          {
            maxBytes: 64 * 1024
          }
        )
      ).rejects.toThrow(/too large/i)
      expect(cancelled).toBe(true)
      expect(pulled).toBeLessThan(16)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
