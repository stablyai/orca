import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { WeComBridge } from './wecom-bridge'
import type { WeComRoutedMessage } from './wecom-router'
import { WeComStateStore } from './wecom-state-store'
import type { WeComReplyBody } from './wecom-ws-types'

const BOT = 'wecom-bot-0001'
const OWNER = 'zhangsan'

function routed(overrides: Partial<WeComRoutedMessage> = {}): WeComRoutedMessage {
  return {
    credential: {
      wecomBotId: BOT,
      secret: 'secret-0001-aaaaaaaa',
      botId: 'bot-a',
      ownerWecomUserId: OWNER,
      updatedAt: '2026-01-01T00:00:00.000Z'
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only id, name, agent and paused.
    bot: { id: 'bot-a', name: 'Scout', agent: 'claude', paused: false } as unknown as Bot,
    reqId: 'callback_msg-1',
    body: { msgid: 'msg-1' },
    msgid: 'msg-1',
    externalId: `${BOT}:group:wr_group_0001`,
    conversationId: 'wr_group_0001',
    senderUserId: OWNER,
    text: 'deploy please',
    role: 'owner',
    isGroup: true,
    ...overrides
  }
}

function createBridge(
  options: {
    startThrows?: boolean
    linked?: boolean
    /** A placeholder the platform never acks, as a slow connection does. */
    stalledPlaceholder?: boolean
  } = {}
) {
  const frames: { reqId: string; body: WeComReplyBody }[] = []
  const starts: unknown[] = []
  const sends: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge uses only start, send and linkedChat.
  const seam = {
    linkedChat: () => (options.linked ? { worktreeId: 'w1' } : null),
    start: async (_host: unknown, _key: unknown, deliveryId: string, input: unknown) => {
      if (options.startThrows) {
        throw new Error('chat store unavailable')
      }
      starts.push({ deliveryId, input })
      return { initial: { outcome: 'accepted' } }
    },
    send: async (_host: unknown, _key: unknown, deliveryId: string, message: unknown) => {
      sends.push({ deliveryId, message })
      return { outcome: 'accepted' }
    }
  } as unknown as ExternalConversationSeam
  const store = new WeComStateStore(':memory:')
  const bridge = new WeComBridge({
    seam: () => seam,
    host: () => ({}),
    stateStore: store,
    send: async (_wecomBotId, reqId, body) => {
      frames.push({ reqId, body })
      if (options.stalledPlaceholder && body.msgtype === 'stream' && body.stream.finish !== true) {
        await new Promise(() => undefined)
      }
    },
    listBotIds: () => [BOT],
    replyJournal: () => null,
    now: () => 5_000
  })
  return { bridge, store, frames, starts, sends }
}

describe('WeComBridge', () => {
  it('opens the reply stream before the turn starts and binds the callback request id', async () => {
    const { bridge, store, frames, starts } = createBridge()

    await bridge.dispatchInbound(routed())

    expect(frames[0]).toMatchObject({
      reqId: 'callback_msg-1',
      body: { msgtype: 'stream', stream: { finish: false } }
    })
    expect(starts).toHaveLength(1)
    expect(store.getReplyBinding(`${BOT}:group:wr_group_0001`, 'msg-1')).toMatchObject({
      reqId: 'callback_msg-1',
      placeholderAccepted: true
    })
    bridge.stop()
    store.close()
  })

  it('starts the turn without waiting for the placeholder’s ack', async () => {
    const { bridge, store, starts } = createBridge({ stalledPlaceholder: true })

    await bridge.dispatchInbound(routed())

    // The frame is out, the platform is slow to ack it, and the agent is already working.
    expect(starts).toHaveLength(1)
    bridge.stop()
    store.close()
  })

  it('answers into the linked chat instead of starting a second one', async () => {
    const { bridge, store, starts, sends } = createBridge({ linked: true })

    await bridge.dispatchInbound(routed())

    expect(starts).toEqual([])
    expect(sends).toHaveLength(1)
    bridge.stop()
    store.close()
  })

  it('tells the asker once when the turn cannot start, and stops owing the reply', async () => {
    const { bridge, store, frames } = createBridge({ startThrows: true })

    await bridge.dispatchInbound(routed())

    expect(frames).toHaveLength(2)
    expect(frames[1]!.body).toMatchObject({
      msgtype: 'stream',
      stream: { finish: true }
    })
    expect(store.getReplyBinding(`${BOT}:group:wr_group_0001`, 'msg-1')).toBeNull()
    bridge.stop()
    store.close()
  })

  it('carries the conversation and role into the asker the agent reads', async () => {
    const { bridge, store, starts } = createBridge()

    await bridge.dispatchInbound(routed())

    expect(starts[0]).toMatchObject({
      deliveryId: 'msg-1',
      input: {
        prompt: 'deploy please',
        asker: {
          userId: OWNER,
          role: 'owner',
          place: { kind: 'channel', id: 'wr_group_0001' }
        },
        reply: { account: `wecom:${BOT}` }
      }
    })
    bridge.stop()
    store.close()
  })
})
