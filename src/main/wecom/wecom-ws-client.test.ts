import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WeComConnectionUpdate } from './wecom-ws-client'
import { WeComWsClient } from './wecom-ws-client'
import { startFakeWeComServer, waitFor, type FakeWeComServer } from './__tests__/fake-wecom-server'

const BOT_ID = 'wecom-bot-0001'
const SECRET = 'secret-value-0001-abcdef'

function makeClient(
  server: FakeWeComServer,
  updates: WeComConnectionUpdate[],
  options: { maxAuthFailureAttempts?: number } = {}
): WeComWsClient {
  return new WeComWsClient({
    wecomBotId: BOT_ID,
    secret: SECRET,
    wsUrl: server.url,
    reconnectBaseMs: 5,
    heartbeatIntervalMs: 10_000,
    ...options,
    onState: (update) => updates.push(update),
    onInbound: () => undefined
  })
}

describe('WeComWsClient', () => {
  const servers: FakeWeComServer[] = []
  const clients: WeComWsClient[] = []

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      client.close()
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
  })

  async function serve(): Promise<FakeWeComServer> {
    const server = await startFakeWeComServer()
    servers.push(server)
    return server
  }

  it('subscribes with the BotID and Secret, then reports connected', async () => {
    const server = await serve()
    const updates: WeComConnectionUpdate[] = []
    const client = makeClient(server, updates)
    clients.push(client)

    client.connect()
    await waitFor(() => client.connectionState === 'connected')

    expect(server.connections).toHaveLength(1)
    expect(server.connections[0]!.subscribeBody[0]).toMatchObject({
      bot_id: BOT_ID,
      secret: SECRET
    })
    expect(updates.at(-1)?.state).toBe('connected')
  })

  it('answers a callback on the same req_id and resolves only on the platform ack', async () => {
    const server = await serve()
    const client = makeClient(server, [])
    clients.push(client)
    client.connect()
    await waitFor(() => client.connectionState === 'connected')

    await client.reply('callback_1', {
      msgtype: 'stream',
      stream: { id: 'stream_1', finish: true, content: 'done' }
    })

    expect(server.replies).toHaveLength(1)
    expect(server.replies[0]!.headers.req_id).toBe('callback_1')
    expect(server.replies[0]!.cmd).toBe('aibot_respond_msg')
  })

  it('treats a refused reply as a failure, never as delivered', async () => {
    const server = await serve()
    const client = makeClient(server, [])
    clients.push(client)
    client.connect()
    await waitFor(() => client.connectionState === 'connected')
    server.refuseRepliesWith(40001)

    await expect(
      client.reply('callback_2', { msgtype: 'markdown', markdown: { content: 'hi' } })
    ).rejects.toThrow('wecom_reply_failed:40001')
  })

  it('stops competing when another host subscribes the same BotID', async () => {
    const server = await serve()
    const updates: WeComConnectionUpdate[] = []
    const client = makeClient(server, updates)
    clients.push(client)
    client.connect()
    await waitFor(() => client.connectionState === 'connected')

    server.pushEvent(server.connections[0]!, 'disconnected_event')
    await waitFor(() => client.connectionState === 'taken_over')

    expect(client.replacedByAnotherHost).toBe(true)
    expect(updates.at(-1)).toMatchObject({ state: 'taken_over', failureReason: 'takeover' })
    const opened = server.connections.length
    // The platform closed us: re-subscribing would only take the connection back and forth.
    await expect(
      vi.waitFor(() => {
        expect(server.connections.length).toBe(opened)
      }, 200)
    ).resolves.toBeUndefined()
  })

  it('gives up with an auth failure once the Secret is refused', async () => {
    const server = await serve()
    server.refuseSubscribeWith(4010)
    const updates: WeComConnectionUpdate[] = []
    const client = makeClient(server, updates, { maxAuthFailureAttempts: 2 })
    clients.push(client)

    client.connect()
    await waitFor(() => client.connectionState === 'failed', 3_000)

    expect(updates.at(-1)).toMatchObject({ state: 'failed', failureReason: 'auth_error' })
    expect(server.connections.length).toBeGreaterThan(0)
  })

  it('says why it is retrying while WeCom keeps refusing the Secret', async () => {
    const server = await serve()
    server.refuseSubscribeWith(4010)
    const updates: WeComConnectionUpdate[] = []
    const client = makeClient(server, updates, { maxAuthFailureAttempts: 8 })
    clients.push(client)

    client.connect()
    await waitFor(() => updates.some((update) => update.state === 'reconnecting'), 3_000)

    // The card must not read "Reconnecting" with no cause while the SDK retries.
    expect(updates.find((update) => update.state === 'reconnecting')?.failureReason).toBe(
      'auth_error'
    )
  })

  it('reconnects after a plain socket close without a second backoff from us', async () => {
    const server = await serve()
    const updates: WeComConnectionUpdate[] = []
    const client = makeClient(server, updates)
    clients.push(client)
    client.connect()
    await waitFor(() => client.connectionState === 'connected')

    server.connections[0]!.socket.terminate()
    await waitFor(() => updates.some((update) => update.state === 'reconnecting'))
    await waitFor(() => client.connectionState === 'connected', 3_000)
    expect(server.connections.length).toBe(2)
  })
})
