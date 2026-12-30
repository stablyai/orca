// Two callbacks in one conversation must not leave the first stream open.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeWeComServer } from './__tests__/fake-wecom-server'
import { WeComBridge } from './wecom-bridge'
import { WeComStateStore } from './wecom-state-store'
import { WeComWsClient } from './wecom-ws-client'

const BOT_ID = 'test_wecom_bot'
const BOT = makeTestBot({
  id: 'bot_1',
  name: 'Scout',
  agent: 'codebuddy',
  wecomBots: [{ wecomBotId: BOT_ID, ownerWeComUserId: 'u1' }]
})

const until = async (read: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !read(); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const admitted: string[] = []
const seamStub = {
  watch: () => () => undefined,
  linkedChat: () => null,
  start: async (_host: unknown, _key: unknown, _id: unknown, input: { prompt: string }) => {
    admitted.push(input.prompt)
    return { initial: { outcome: 'accepted' } }
  },
  send: async () => ({ outcome: 'accepted' })
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seam stub answers only start/send/linkedChat/watch.
const seam = seamStub as unknown as ExternalConversationSeam

describe('WeComBridge conversation streams', () => {
  let server: FakeWeComServer
  let client: WeComWsClient
  let stateStore: WeComStateStore
  let bridge: WeComBridge

  beforeEach(async () => {
    admitted.splice(0)
    server = await FakeWeComServer.listen()
    stateStore = new WeComStateStore(':memory:')
    client = new WeComWsClient({
      wecomBotId: BOT_ID,
      secret: 'TEST_ONLY_secret',
      url: server.url,
      limits: { handshakeTimeoutMs: 2_000, pingIntervalMs: 40, replyAckTimeoutMs: 500 },
      onMessage: (message) => void bridge.handleMessage(BOT_ID, message)
    })
    bridge = new WeComBridge(
      {
        seam: () => seam,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused host stub.
        host: () => ({}) as ExternalConversationHost,
        stateStore,
        getClient: (id) => (id === BOT_ID ? client : null),
        listConnectedBotIds: () => [BOT_ID],
        getBot: () => null,
        getInstallationId: () => undefined,
        replyJournal: () => null
      },
      {
        stateStore,
        getBot: () => BOT,
        getLink: () => ({ bot: BOT, ownerWeComUserId: 'u1' }),
        pairOwner: async () => false
      }
    )
    await client.start()
  })

  afterEach(async () => {
    client.close()
    bridge.stopWatching()
    await server.close()
  })

  it('admits three callbacks in order without waiting on the previous acknowledgement', async () => {
    const push = (msgid: string, reqId: string, content: string) =>
      server.pushCallback(
        {
          msgid,
          chattype: 'single',
          from: { userid: 'u1' },
          msgtype: 'text',
          text: { content }
        },
        reqId
      )
    push('m1', 'cb_1', 'first words')
    await until(() => admitted.length === 1)
    // Hold acknowledgements so a blocking finish would reorder the next two messages.
    server.pauseAcks()
    push('m2', 'cb_2', 'later words')
    push('m3', 'cb_3', 'third words')
    await until(() => admitted.length === 3)
    expect(admitted).toEqual(['first words', 'later words', 'third words'])
  })

  it('finishes the earlier callback stream before the later one takes the conversation', async () => {
    server.pushCallback(
      {
        msgid: 'm1',
        chattype: 'single',
        from: { userid: 'u1' },
        msgtype: 'text',
        text: { content: 'first words' }
      },
      'cb_1'
    )
    await until(() => server.commands('aibot_respond_msg').length === 1)
    server.pushCallback(
      {
        msgid: 'm2',
        chattype: 'single',
        from: { userid: 'u1' },
        msgtype: 'text',
        text: { content: 'later words' }
      },
      'cb_2'
    )
    await until(() => server.commands('aibot_respond_msg').length >= 3)
    const frames = server.commands('aibot_respond_msg')
    const first = frames.filter((frame) => frame.headers.req_id === 'cb_1')
    expect(first.length).toBeGreaterThanOrEqual(2)
    expect(first.at(-1)?.body).toMatchObject({ stream: { finish: true } })
    expect(frames.filter((frame) => frame.headers.req_id === 'cb_2')).toHaveLength(1)
  })
})
