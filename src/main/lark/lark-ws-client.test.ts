import { afterEach, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { setMainHttpClient } from '../network/http-client'
import { PROXY_ENVIRONMENT_KEYS } from '../../shared/network/network-proxy'
import { startConnectProxy } from '../../shared/network/websocket/connect-proxy.test-fixture'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { encodePbbp2Frame } from './lark-pbbp2'
import { LarkWsClient } from './lark-ws-client'

const APP_ID = 'cli_a1b2c3d4e5f60099'
const APP_SECRET = 'sec_ws_client_test'

describe('LarkWsClient against FakeLarkServer', () => {
  const servers: FakeLarkServer[] = []
  const clients: LarkWsClient[] = []

  afterEach(async () => {
    vi.useRealTimers()
    setMainHttpClient(null)
    setNetworkProxySettingsSource(null)
    vi.unstubAllEnvs()
    for (const client of clients.splice(0)) {
      client.close()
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

  it('discovers endpoint with locale=zh, sends control ping, and rejects invalid fake chunk counts', async () => {
    const server = await startServer()
    server.wsClientConfig = {
      PingInterval: 30,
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
    await vi.waitFor(() => expect(server.pings.length).toBeGreaterThanOrEqual(1))
    expect(server.pings[0]).toMatchObject({
      seqId: 0n,
      logId: 0n,
      service: 1,
      method: 0,
      headers: [{ key: 'type', value: 'ping' }]
    })
    await expect(
      server.pushEvent(APP_ID, 'im.message.receive_v1', {}, { chunks: 1.5 })
    ).rejects.toThrow(RangeError)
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
      'card.action.trigger': (payload) => {
        received.push(payload)
        return { toast: { type: 'info', content: 'ok' } }
      },
      'boom.event': () => {
        throw new Error('handler exploded')
      }
    })
    await server.waitForClient(APP_ID)

    const bigSeqId = (1n << 60n) + 42n
    const bigLogId = (1n << 61n) + 99n
    const multiAck = await server.pushEvent(
      APP_ID,
      'im.message.receive_v1',
      { message: { message_id: 'om_multi_1', text: 'chunked payload '.repeat(20) } },
      {
        chunks: 3,
        reverseOrder: true,
        seqId: bigSeqId,
        logId: bigLogId,
        payloadEncoding: 'utf8',
        payloadType: 'json'
      }
    )
    expect(multiAck.ackCode).toBe(200)
    expect(multiAck.seqId).toBe(bigSeqId)
    expect(multiAck.logId).toBe(bigLogId)
    expect(multiAck.payloadEncoding).toBe('utf8')
    expect(multiAck.payloadType).toBe('json')
    expect(Number(multiAck.bizRt)).toBeGreaterThanOrEqual(0)
    expect(received).toHaveLength(1)

    // Own-property handler lookup: prototype keys must not invoke Object.prototype methods.
    const ctorAck = await server.pushEvent(APP_ID, 'constructor', { secret: 'do_not_echo' })
    expect(ctorAck.ackCode).toBe(200)
    expect(ctorAck.ackData).toBeUndefined()
    const protoAck = await server.pushEvent(APP_ID, '__proto__', {})
    expect(protoAck.ackCode).toBe(200)
    expect(protoAck.ackData).toBeUndefined()

    // Handler return value is base64-encoded JSON in ACK; event.token overrides header.token.
    const cardAck = await server.pushEvent(APP_ID, 'card.action.trigger', { token: 'callback_tok' })
    expect(cardAck.ackCode).toBe(200)
    expect(cardAck.ackData).toEqual({ toast: { type: 'info', content: 'ok' } })
    expect(received[1]).toMatchObject({ token: 'callback_tok' })

    const errAck = await server.pushEvent(APP_ID, 'boom.event', {})
    expect(errAck.ackCode).toBe(500)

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
    await vi.waitFor(() => expect(warnSpy).toHaveBeenCalledTimes(1))
    // Throttled: boom + 2 malformed frames within 30s only log once, without raw payload snippets.
    expect(warnSpy.mock.calls[0]?.[1]).not.toContain('secret')

    const afterMalformedAck = await server.pushEvent(APP_ID, 'im.message.receive_v1', {
      message: { message_id: 'om_after_bad' }
    })
    expect(afterMalformedAck.ackCode).toBe(200)
    expect(received).toHaveLength(3)
    expect(warnSpy).toHaveBeenCalledTimes(1)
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
      onReady: () => events.push('ready'),
      onReconnecting: () => {
        events.push('reconnecting')
        throw new Error('throwing lifecycle callback must not kill reconnect loop')
      },
      onReconnected: () => events.push('reconnected'),
      onError: (e) => events.push(`error:${e.message}`)
    })
    clients.push(client)
    client.start({})

    await server.waitForClient(APP_ID)
    await vi.waitFor(() => expect(events).toEqual(['ready']))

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

  async function startFastPingClient(suppressPong: boolean) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const server = await startServer()
    server.wsClientConfig = {
      PingInterval: 5,
      ReconnectCount: -1,
      ReconnectInterval: 0.03,
      ReconnectNonce: 0
    }
    server.suppressPong = suppressPong
    const client = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl,
      pingTimeoutSec: 30
    })
    clients.push(client)
    client.start({})
    await server.waitForClient(APP_ID)
    await vi.waitFor(() => expect(server.pings).toHaveLength(1), { timeout: 2_000 })
    return server
  }

  async function advanceOnePingInterval(server: FakeLarkServer): Promise<void> {
    const expected = server.pings.length + 1
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(server.pings).toHaveLength(expected))
  }

  it('reconnects a silent socket within the ping timeout when pings are sent more often than the timeout', async () => {
    const server = await startFastPingClient(true)

    // Pings at 5s..25s must not postpone the 30s deadline set by the first unanswered ping.
    for (let i = 0; i < 5; i += 1) {
      await advanceOnePingInterval(server)
    }
    expect(server.connectCounts.get(APP_ID)).toBe(1)

    await vi.advanceTimersByTimeAsync(5_000)
    await vi.waitFor(() => expect(server.connectCounts.get(APP_ID)).toBe(2), { timeout: 2_000 })
  })

  it('keeps a healthy fast-ping connection open past the ping timeout', async () => {
    const server = await startFastPingClient(false)

    for (let i = 0; i < 20; i += 1) {
      await advanceOnePingInterval(server)
    }
    expect(server.connectCounts.get(APP_ID)).toBe(1)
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

  it('keeps ReconnectCount budget stable across reconnect attempts and allows one reconnect after ReconnectCount=0 startup failure', async () => {
    const server = await startServer()
    server.wsClientConfig = {
      PingInterval: 30,
      ReconnectCount: 2,
      ReconnectInterval: 0.02,
      ReconnectNonce: 0
    }

    const onReconnected = vi.fn()
    const onError = vi.fn()
    const client = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl,
      onReconnected,
      onError
    })
    clients.push(client)
    client.start({})
    await server.waitForClient(APP_ID)

    // During reconnect cycle (budget=2), attempt 1 receives ReconnectCount=1 and fails handshake; snapshot keeps budget at 2 so attempt 2 reconnects.
    server.endpointOverrides.push({
      httpStatus: 200,
      body: {
        code: 0,
        data: {
          URL: 'ws://127.0.0.1:1/ws?service_id=1',
          ClientConfig: {
            PingInterval: 30,
            ReconnectCount: 1,
            ReconnectInterval: 0.02,
            ReconnectNonce: 0
          }
        }
      }
    })
    server.forceDisconnect(APP_ID, 1006)
    await vi.waitFor(() => expect(onReconnected).toHaveBeenCalledTimes(1), { timeout: 2_000 })
    expect(onError).not.toHaveBeenCalled()

    // Startup where discovery supplies ReconnectCount=0 + ReconnectNonce=0 and handshake fails still performs 1 reconnect attempt and connects.
    server.endpointOverrides.push({
      httpStatus: 200,
      body: {
        code: 0,
        data: {
          URL: 'ws://127.0.0.1:1/ws?service_id=1',
          ClientConfig: {
            PingInterval: 30,
            ReconnectCount: 0,
            ReconnectInterval: 0.02,
            ReconnectNonce: 0
          }
        }
      }
    })
    const onReady2 = vi.fn()
    const onError2 = vi.fn()
    const client2 = new LarkWsClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      domain: server.baseUrl,
      onReady: onReady2,
      onError: onError2
    })
    clients.push(client2)
    client2.start({})
    await vi.waitFor(() => expect(onReady2).toHaveBeenCalledTimes(1), { timeout: 2_000 })
    expect(onError2).not.toHaveBeenCalled()
  })

  it('discovers the endpoint via the main HTTP client and tunnels the socket through the app proxy', async () => {
    for (const key of PROXY_ENVIRONMENT_KEYS) {
      vi.stubEnv(key, '')
    }
    const server = await startServer()
    const proxy = await startConnectProxy({ forwardPort: Number(new URL(server.baseUrl).port) })

    try {
      const endpointUrls: string[] = []
      setMainHttpClient({
        proxySession: () => null,
        fetch: async (url) => {
          endpointUrls.push(url)
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                URL: `ws://lark-ws.invalid:443/ws?service_id=1&app_id=${APP_ID}`,
                ClientConfig: {
                  PingInterval: 30,
                  ReconnectCount: 0,
                  ReconnectInterval: 0.05,
                  ReconnectNonce: 0
                }
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
      })
      setNetworkProxySettingsSource(() => ({ httpProxyUrl: `http://127.0.0.1:${proxy.port}` }))

      const onReady = vi.fn()
      const client = new LarkWsClient({
        appId: APP_ID,
        appSecret: APP_SECRET,
        domain: 'https://lark-endpoint.invalid',
        onReady
      })
      clients.push(client)
      client.start({})

      await server.waitForClient(APP_ID)
      await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(1))
      expect(endpointUrls).toEqual(['https://lark-endpoint.invalid/callback/ws/endpoint'])
      expect(proxy.connects.map((connect) => connect.url)).toEqual(['lark-ws.invalid:443'])
      client.close()
    } finally {
      await proxy.close()
    }
  })
})
