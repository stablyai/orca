import { afterEach, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { setMainHttpClient } from '../network/http-client'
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
})
