import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WECOM_TEXT,
  type WeComFrame,
  type WeComInboundMessage
} from '#shared/connector-bot-wecom-contract'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { FakeWeComServer, REFUSED_BOT_ID } from './__tests__/fake-wecom-server'
import { WeComStreamReply } from './wecom-stream-reply'
import { WeComWsClient, type WeComWsClientOptions } from './wecom-ws-client'

const BOT_ID = 'test_wecom_bot'
const SECRET = 'TEST_ONLY_secret'

const limits: NonNullable<WeComWsClientOptions['limits']> = {
  handshakeTimeoutMs: 2_000,
  pingIntervalMs: 40,
  replyAckTimeoutMs: 300
}

const until = async (read: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 200 && !read(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  if (!read()) {
    throw new Error(`timed out waiting for ${what}`)
  }
}

describe('WeComWsClient against FakeWeComServer', () => {
  const clients: WeComWsClient[] = []
  const servers: FakeWeComServer[] = []

  afterEach(async () => {
    setNetworkProxySettingsSource(null)
    vi.restoreAllMocks()
    for (const client of clients.splice(0)) {
      client.close()
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
  })

  async function startServer() {
    const server = await FakeWeComServer.listen()
    servers.push(server)
    return server
  }

  function connect(
    server: FakeWeComServer,
    botId = BOT_ID,
    extra: Partial<ConstructorParameters<typeof WeComWsClient>[0]> = {}
  ) {
    const client = new WeComWsClient({
      wecomBotId: botId,
      secret: SECRET,
      url: server.url,
      limits,
      onMessage: () => undefined,
      ...extra
    })
    clients.push(client)
    return client
  }

  it('subscribes, receives callbacks, and answers each reply only after the ack', async () => {
    const server = await startServer()
    const messages: string[] = []
    const client = connect(server, BOT_ID, {
      onMessage: (message) => messages.push(message.msgId)
    })
    await client.start()
    expect(client.isConnected).toBe(true)

    server.pushCallback(
      {
        msgid: 'm1',
        chattype: 'single',
        from: { userid: 'u1' },
        msgtype: 'text',
        text: { content: 'hi' }
      },
      'cb_1'
    )
    await until(() => messages.length === 1, 'the callback')

    const ack = await client.reply('cb_1', {
      msgtype: 'stream',
      stream: { id: 's1', content: 'x', finish: false }
    })
    expect(ack.errcode).toBe(0)
    expect(server.commands('aibot_respond_msg')[0]?.headers.req_id).toBe('cb_1')

    const sent = await client.send({
      chatid: 'u1',
      msgtype: 'markdown',
      markdown: { content: 'later' }
    })
    expect(sent.errcode).toBe(0)
    expect(server.commands('aibot_send_msg')).toHaveLength(1)

    await until(() => server.commands('ping').length >= 1, 'a ping')
  })

  it('replies to a callback with the folded thinking state as the first frame', async () => {
    const server = await startServer()
    const client = connect(server)
    await client.start()
    const streams = new WeComStreamReply({
      reply: (reqId, body) => client.reply(reqId, body),
      limits: { streamStopMs: 300_000 }
    })
    const reqId = server.pushCallback({
      msgid: 'm_think',
      chattype: 'single',
      from: { userid: 'u1' },
      msgtype: 'text',
      text: { content: 'hi' }
    })
    await streams.open(reqId)
    await until(() => server.commands('aibot_respond_msg').length === 1, 'the first frame')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake server records only frames its own client sent.
    const frame = server.commands('aibot_respond_msg')[0] as WeComFrame<{
      stream: { content: string; finish: boolean }
    }>
    expect(frame.body?.stream.content).toBe(WECOM_TEXT.holding)
    expect(frame.body?.stream.finish).toBe(false)
    streams.setThink(reqId, 'Reading a file')
    await until(() => server.commands('aibot_respond_msg').length === 2, 'the progress frame')
    await streams.finish(reqId, 'Done')
    await until(() => server.commands('aibot_respond_msg').length === 3, 'the final frame')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake server records only frames its own client sent.
    const frames = server.commands('aibot_respond_msg') as WeComFrame<{
      stream: { content: string }
    }>[]
    expect(frames.map((f) => f.body?.stream.content.match(/<think>/g)?.length ?? 0)).toEqual([
      1, 1, 1
    ])
  })

  it('decodes an encrypted image and a mixed message with their caption and media', async () => {
    const server = await startServer()
    const messages: WeComInboundMessage[] = []
    const client = connect(server, BOT_ID, { onMessage: (message) => messages.push(message) })
    await client.start()
    server.pushCallback(
      {
        msgid: 'm_image',
        chattype: 'single',
        from: { userid: 'u1' },
        msgtype: 'image',
        image: { url: 'https://qpic.cn/pic', aeskey: 'test_aeskey' }
      },
      'cb_image'
    )
    server.pushCallback(
      {
        msgid: 'm_mixed',
        chattype: 'single',
        from: { userid: 'u1' },
        msgtype: 'mixed',
        mixed: {
          msg_item: [
            { msgtype: 'text', text: { content: 'caption words' } },
            { msgtype: 'image', image: { url: 'https://qpic.cn/two', aeskey: 'test_aeskey_2' } }
          ]
        }
      },
      'cb_mixed'
    )
    await until(() => messages.length === 2, 'both callbacks')
    expect(messages[0]).toMatchObject({
      text: null,
      unsupported: false,
      media: [{ url: 'https://qpic.cn/pic', aeskey: 'test_aeskey' }]
    })
    expect(messages[1]).toMatchObject({
      text: 'caption words',
      unsupported: false,
      media: [{ url: 'https://qpic.cn/two', aeskey: 'test_aeskey_2' }]
    })
  })

  it('decodes file, video, voice and multi-item mixed callbacks', async () => {
    const server = await startServer()
    const messages: WeComInboundMessage[] = []
    const client = connect(server, BOT_ID, { onMessage: (message) => messages.push(message) })
    await client.start()
    const push = (msgid: string, body: Record<string, unknown>) =>
      server.pushCallback(
        {
          msgid,
          chattype: 'single',
          from: { userid: 'u1' },
          ...body
        },
        `cb_${msgid}`
      )
    push('m_file', {
      msgtype: 'file',
      file: { url: 'https://ww-aibot-img-1258476243.cos.ap-guangzhou.myqcloud.com/f', aeskey: 'k1' }
    })
    push('m_video', {
      msgtype: 'video',
      video: {
        url: 'https://ww-aibot-img-1258476243.cos.ap-guangzhou.myqcloud.com/v',
        aeskey: 'k2'
      }
    })
    push('m_voice', { msgtype: 'voice', voice: { content: 'spoken words' } })
    push('m_mixed_many', {
      msgtype: 'mixed',
      mixed: {
        msg_item: [
          { msgtype: 'text', text: { content: 'first words' } },
          { msgtype: 'image', image: { url: 'https://qpic.cn/a', aeskey: 'k3' } },
          { msgtype: 'text', text: { content: 'second words' } },
          { msgtype: 'image', image: { url: 'https://qpic.cn/b', aeskey: 'k4' } }
        ]
      }
    })
    await until(() => messages.length === 4, 'all four callbacks')
    expect(messages[0]).toMatchObject({ unsupported: false, media: [{ kind: 'file' }] })
    expect(messages[1]).toMatchObject({ unsupported: false, media: [{ kind: 'video' }] })
    expect(messages[2]).toMatchObject({ text: 'spoken words', unsupported: false, media: [] })
    expect(messages[3]).toMatchObject({
      text: 'first words\nsecond words',
      unsupported: false,
      media: [{ kind: 'image' }, { kind: 'image' }]
    })
  })

  it('reports a refused Secret as auth_error and never retries', async () => {
    const server = await startServer()
    const stopped = vi.fn()
    const client = connect(server, REFUSED_BOT_ID, { onStopped: stopped })
    await client.start()
    expect(stopped).toHaveBeenCalledWith({ reason: 'auth_error', errcode: 60020, errmsg: '' })
    expect(server.received).toHaveLength(0)
  })

  it('stops for good when another connection takes the bot over', async () => {
    const server = await startServer()
    const stopped = vi.fn()
    const client = connect(server, BOT_ID, { onStopped: stopped })
    await client.start()
    server.pushDisconnectedEvent()
    await until(() => stopped.mock.calls.length > 0, 'the stop')
    expect(stopped).toHaveBeenCalledWith({ reason: 'replaced' })
    expect(client.isConnected).toBe(false)
  })

  it('invalidates a callback whose reply acknowledgement timed out', async () => {
    const server = await startServer()
    const client = connect(server, BOT_ID, { limits: { ...limits, replyAckTimeoutMs: 30 } })
    await client.start()
    server.pauseAcks()
    const body = { msgtype: 'stream', stream: { id: 's1', content: 'x', finish: false } }
    await expect(client.reply('cb_late', body)).rejects.toThrow('wecom_ack_timeout')
    await expect(client.reply('cb_late', body)).rejects.toThrow('wecom_callback_invalid')
    // The late acknowledgement must not confirm a later frame for this callback.
    server.answer('cb_late', 0)
    await expect(client.reply('cb_late', body)).rejects.toThrow('wecom_callback_invalid')
    expect(server.commands('aibot_respond_msg')).toHaveLength(1)
  })

  it('rejects a reply already queued when its callback times out', async () => {
    const server = await startServer()
    const client = connect(server, BOT_ID, { limits: { ...limits, replyAckTimeoutMs: 30 } })
    await client.start()
    server.pauseAcks()
    const body = { msgtype: 'stream', stream: { id: 's1', content: 'x', finish: false } }
    const first = client.reply('cb_queue', body)
    const queued = client.reply('cb_queue', body)
    await expect(first).rejects.toThrow('wecom_ack_timeout')
    await expect(queued).rejects.toThrow('wecom_callback_invalid')
    // The queued frame was never sent, so a proactive fallback cannot duplicate it.
    expect(server.commands('aibot_respond_msg')).toHaveLength(1)
  })

  it('drops a socket that stops answering pings and connects again', async () => {
    const server = await startServer()
    const states: string[] = []
    const client = connect(server, BOT_ID, { onState: (state) => states.push(state) })
    await client.start()
    server.pauseAcks()
    // The server keeps ignoring pings, so each new socket is dropped the same way.
    await until(
      () => states.filter((state) => state === 'reconnecting').length >= 2,
      'two reconnects'
    )
    expect(states.slice(0, 3)).toEqual(['connecting', 'connected', 'reconnecting'])
  })
})
