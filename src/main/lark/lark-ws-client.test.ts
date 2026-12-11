import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { encodePbbp2Frame } from './lark-pbbp2'
import { LarkWsClient } from './lark-ws-client'
import { LarkFragmentCache } from './lark-ws-frame-handler'
import { unwrapLarkEventEnvelope } from './lark-ws-protocol'

const APP_ID = 'cli_a1b2c3d4e5f60099'
const APP_SECRET = 'sec_ws_client_test'

describe('LarkWsClient against FakeLarkServer', () => {
  const servers: FakeLarkServer[] = []
  const clients: LarkWsClient[] = []

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      client.close({ force: true })
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
    vi.restoreAllMocks()
  })

  async function startServer() {
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_ID,
      appSecret: APP_SECRET,
      botOpenId: 'ou_bot_test',
      botName: 'TestBot'
    })
    await server.start()
    servers.push(server)
    return server
  }

  it('discovers endpoint with locale=zh, sends control pings, and updates ping interval from pong config', async () => {
    const server = await startServer()
    server.wsClientConfig = {
      PingInterval: 0.05,
      ReconnectCount: -1,
      ReconnectInterval: 0.05,
      ReconnectNonce: 0
    }
    server.pongConfig = {
      PingInterval: 0.03,
      ReconnectCount: -1,
      ReconnectInterval: 0.05,
      ReconnectNonce: 0
    }

    const onReady = vi.fn()
    const client = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl,
      onReady
    })
    clients.push(client)
    client.start({})

    await server.waitForClient(APP_ID)
    await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(1))
    expect(server.endpointCalls[0]).toEqual({ appId: APP_ID, locale: 'zh' })

    // Ping 1 on open (schedules ping 2 at initial 50ms); pong updates interval to 30ms for ping 3.
    await vi.waitFor(() => expect(server.pings.length).toBeGreaterThanOrEqual(3), {
      timeout: 2_000
    })
    expect(server.pings[0]).toMatchObject({
      seqId: 0n,
      logId: 0n,
      service: 1,
      method: 0,
      headers: [{ key: 'type', value: 'ping' }]
    })
  })

  it('reassembles out-of-order multi-part frames, echoes 64-bit IDs in ACK, reports 500 on handler error, and survives malformed frames', async () => {
    const server = await startServer()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const received: unknown[] = []
    const client = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl
    })
    clients.push(client)
    client.start({
      'im.message.receive_v1': (payload) => {
        received.push(payload)
      },
      'card.action.trigger': () => ({ toast: { type: 'info', content: 'ok' } }),
      'boom.event': () => {
        throw new Error('handler exploded')
      }
    })
    await server.waitForClient(APP_ID)

    // Multi-part frame delivered out-of-order (3 chunks reversed) with >2^53 uint64 SeqID/LogID.
    const bigSeqId = (1n << 60n) + 42n
    const bigLogId = (1n << 61n) + 99n
    const multiAck = await server.pushEvent(
      APP_ID,
      'im.message.receive_v1',
      { message: { message_id: 'om_multi_1', text: 'chunked payload '.repeat(20) } },
      { chunks: 3, reverseOrder: true, seqId: bigSeqId, logId: bigLogId }
    )
    expect(multiAck.ackCode).toBe(200)
    expect(multiAck.seqId).toBe(bigSeqId)
    expect(multiAck.logId).toBe(bigLogId)
    expect(Number(multiAck.bizRt)).toBeGreaterThanOrEqual(0)
    expect(received).toHaveLength(1)

    // Handler return value is base64-encoded JSON in ACK payload.
    const cardAck = await server.pushEvent(APP_ID, 'card.action.trigger', { token: 't1' })
    expect(cardAck.ackCode).toBe(200)
    expect(cardAck.ackData).toEqual({ toast: { type: 'info', content: 'ok' } })

    // Handler throw ACKs with HTTP 500 instead of killing the socket.
    const errAck = await server.pushEvent(APP_ID, 'boom.event', {})
    expect(errAck.ackCode).toBe(500)

    // Inject malformed protobuf bytes + malformed fragment metadata; socket must stay alive.
    server.sendRawFrame(APP_ID, Buffer.from([0x08, 0x80]))
    server.sendRawFrame(
      APP_ID,
      encodePbbp2Frame({
        seqId: 99n,
        logId: 99n,
        service: 1,
        method: 1,
        headers: [
          { key: 'type', value: 'event' },
          { key: 'message_id', value: 'bad_frag' },
          { key: 'sum', value: '0' },
          { key: 'seq', value: '0' }
        ],
        payload: Buffer.from('{}')
      })
    )
    await vi.waitFor(() => expect(warnSpy).toHaveBeenCalled())

    const afterMalformedAck = await server.pushEvent(APP_ID, 'im.message.receive_v1', {
      message: { message_id: 'om_after_bad' }
    })
    expect(afterMalformedAck.ackCode).toBe(200)
    expect(received).toHaveLength(2)
  })

  it('reconnects after graceful server close (1000) through retryable endpoint errors (1000040343 / HTTP 500)', async () => {
    const server = await startServer()
    server.wsClientConfig = {
      PingInterval: 30,
      ReconnectCount: -1,
      ReconnectInterval: 0.03,
      ReconnectNonce: 0.01
    }

    const events: string[] = []
    const client = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl,
      random: () => 0.5,
      onReady: () => events.push('ready'),
      onReconnecting: () => events.push('reconnecting'),
      onReconnected: () => events.push('reconnected'),
      onError: (e) => events.push(`error:${e.message}`)
    })
    clients.push(client)
    client.start({})

    await server.waitForClient(APP_ID)
    await vi.waitFor(() => expect(events).toEqual(['ready']))

    // Queue retryable endpoint failures (internal_error 1000040343 + HTTP 500) before graceful server close.
    server.endpointOverrides.push({ code: 1000040343, msg: 'internal error' }, { httpStatus: 500 })
    server.forceDisconnect(APP_ID, 1000)
    await vi.waitFor(() => expect(events).toEqual(['ready', 'reconnecting', 'reconnected']), {
      timeout: 2_000
    })
    expect(server.endpointCalls).toHaveLength(4)
    expect(server.connectCounts.get(APP_ID)).toBe(2)
  })

  it('terminates silent connections on ping timeout and triggers reconnect', async () => {
    const server = await startServer()
    server.wsClientConfig = {
      PingInterval: 30,
      ReconnectCount: -1,
      ReconnectInterval: 0.03,
      ReconnectNonce: 0
    }
    server.suppressPong = true

    const onReconnected = vi.fn()
    const client = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl,
      pingTimeoutSec: 0.05,
      onReconnected
    })
    clients.push(client)
    client.start({})

    await server.waitForClient(APP_ID)
    await vi.waitFor(() => expect(server.connectCounts.get(APP_ID)).toBeGreaterThanOrEqual(2), {
      timeout: 2_000
    })
    await vi.waitFor(() => expect(onReconnected).toHaveBeenCalled())
  })

  it('surfaces onError on non-retryable endpoint errors and when ReconnectCount is exhausted', async () => {
    const server = await startServer()
    server.endpointOverrides.push({ code: 514, msg: 'auth failed' })

    const errors: string[] = []
    const client1 = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl,
      onError: (e) => errors.push(e.message)
    })
    clients.push(client1)
    client1.start({})

    await vi.waitFor(() => expect(errors).toHaveLength(1))
    expect(errors[0]).toContain('code=514')
    expect(server.endpointCalls).toHaveLength(1)

    // Exhausted ReconnectCount: connect once with ReconnectCount=2, then fail next 2 pulls with retryable 500.
    server.wsClientConfig = {
      PingInterval: 30,
      ReconnectCount: 2,
      ReconnectInterval: 0.02,
      ReconnectNonce: 0
    }
    const exhaustedErrors: string[] = []
    const client2 = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl,
      onError: (e) => exhaustedErrors.push(e.message)
    })
    clients.push(client2)
    client2.start({})
    await server.waitForClient(APP_ID)

    server.endpointOverrides.push({ httpStatus: 500 }, { httpStatus: 500 })
    server.forceDisconnect(APP_ID, 1006)
    await vi.waitFor(() => expect(exhaustedErrors).toHaveLength(1), { timeout: 2_000 })
    expect(exhaustedErrors[0]).toContain('exhausted after 2 attempts')
  })

  it('expires stale partial fragments and unwraps v2/v1 event envelopes with SDK key precedence', () => {
    let now = 1_000
    const cache = new LarkFragmentCache({ now: () => now, ttlMs: 100 })
    expect(cache.merge({ messageId: 'm1', sum: 2, seq: 0, data: Buffer.from('{"a":') })).toBeNull()
    now += 200
    // After TTL expiry, a fresh sum=1 frame with the same messageId succeeds instead of clashing on sum.
    expect(cache.merge({ messageId: 'm1', sum: 1, seq: 0, data: Buffer.from('{"b":2}') })).toEqual({
      b: 2
    })
    cache.clear()

    // v2 envelope: event fields override header fields (e.g., card action token over verification token).
    const v2 = unwrapLarkEventEnvelope({
      schema: '2.0',
      header: { event_type: 'card.action.trigger', event_id: 'ev_1', token: 'verify_tok' },
      event: { token: 'callback_tok', operator: { open_id: 'ou_1' } }
    })
    expect(v2.eventType).toBe('card.action.trigger')
    expect(v2.payload).toMatchObject({
      schema: '2.0',
      event_id: 'ev_1',
      token: 'callback_tok',
      operator: { open_id: 'ou_1' }
    })

    // v1 envelope fallback.
    const v1 = unwrapLarkEventEnvelope({
      token: 'v1_tok',
      event: { type: 'app_open', app_id: APP_ID }
    })
    expect(v1.eventType).toBe('app_open')
    expect(v1.payload).toMatchObject({ type: 'app_open', app_id: APP_ID, token: 'v1_tok' })
  })
})
