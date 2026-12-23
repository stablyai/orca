import { describe, expect, it } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkReplyAccount } from './lark-message-text'
import { LarkReplyDrainer } from './lark-reply-drainer'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP = 'cli_a1b2c3d4e5f60001'
const sentKey = (deliveryId: string, appId = APP): string =>
  `${larkReplyAccount(appId)}:${deliveryId}`

describe('LarkReplyDrainer uuid limit', () => {
  it('delivers replies for 132-char prompt-answer delivery ids within Lark 50-char uuid limit', async () => {
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP,
      appSecret: 'sec_test_1',
      botOpenId: 'ou_bot_demo',
      botName: 'Scout'
    })
    await server.start()
    const store = new LarkStateStore(':memory:')
    store.upsertThread({
      appId: APP,
      threadId: 'omt_demo_thread',
      rootMessageId: 'om_demo_root',
      chatId: 'oc_demo_group',
      botId: 'bot_demo',
      now: 1
    })
    const longId =
      'prompt-answer:codex:01a28126-7f90-4a3e-9a8d-2c5e8b7a1111:item_0123456789abcdef0123456789abcdef:9f1d4c3e-8b2a-4c1d-a5e6-1234567890ab'
    expect(longId.length).toBeGreaterThan(120)

    const makeRows = (): JournalConnectorReplyRow[] => [
      {
        account: larkReplyAccount(APP),
        deliveryId: longId,
        conversation: { source: 'lark', externalId: `${APP}:omt_demo_thread` },
        sessionId: 's1',
        epoch: 'e1',
        messageId: 'm-group',
        queued: false,
        fill: { outcome: 'answered', answerDeliveryId: longId, prose: 'Got it — Red.', filledAt: 1 }
      },
      {
        account: larkReplyAccount(APP),
        deliveryId: `${longId}:dm`,
        conversation: { source: 'lark', externalId: `${APP}:oc_demo_dm` },
        sessionId: 's2',
        epoch: 'e1',
        messageId: 'm-dm',
        queued: false,
        fill: {
          outcome: 'answered',
          answerDeliveryId: `${longId}:dm`,
          prose: 'Got it — Blue.',
          filledAt: 2
        }
      }
    ]
    const client = new LarkRestClient({
      appId: APP,
      appSecret: 'sec_test_1',
      region: 'feishu',
      baseUrl: server.baseUrl
    })
    const drainOnce = async () => {
      const rows = makeRows()
      const sent = new Set<string>()
      const journal: ConnectorReplyJournal = {
        read: async () => rows,
        readOwed: async (account, after, limit) =>
          rows
            .filter((row) => row.account === account && !sent.has(`${account}:${row.deliveryId}`))
            .filter((row) => after === null || row.deliveryId > after)
            .slice(0, limit),
        fillOutcomes: async () => true,
        sent: async (keys) => {
          keys.forEach((key) => sent.add(`${key.account}:${key.deliveryId}`))
        }
      }
      const drainer = new LarkReplyDrainer({
        stateStore: store,
        getClient: () => client,
        listConnectedAppIds: () => [APP],
        getBotNameForApp: () => 'Scout',
        replyJournal: () => journal,
        replyInThreadDisabled: new Set(),
        recallStatusCard: async () => {}
      })
      try {
        await drainer.drain(APP)
      } finally {
        drainer.stop()
      }
      return sent
    }
    try {
      const firstSent = await drainOnce()
      expect(firstSent.has(sentKey(longId))).toBe(true)
      expect(firstSent.has(sentKey(`${longId}:dm`))).toBe(true)

      const firstOps = server.ops.filter((op) => op.kind === 'reply' || op.kind === 'send')
      expect(firstOps).toHaveLength(2)
      for (const op of firstOps) {
        expect(op.uuid).toBeDefined()
        expect(op.uuid!.length).toBeLessThanOrEqual(50)
      }
      expect(firstOps[0]!.uuid).not.toBe(firstOps[1]!.uuid)

      // Retry of the same long delivery ids sends the exact same hashed uuid so FakeLarkServer dedupes it.
      const secondSent = await drainOnce()
      expect(secondSent.has(sentKey(longId))).toBe(true)
      expect(secondSent.has(sentKey(`${longId}:dm`))).toBe(true)
      const allOps = server.ops.filter((op) => op.kind === 'reply' || op.kind === 'send')
      expect(allOps).toHaveLength(2)
    } finally {
      store.close()
      await server.close()
    }
  })
})
