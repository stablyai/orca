import { describe, expect, it } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { larkReplyAccount, LarkReplyDrainer } from './lark-reply-drainer'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP = 'cli_a1b2c3d4e5f60001'

function quietRow(index: number): JournalConnectorReplyRow {
  const deliveryId = `d${String(index).padStart(4, '0')}`
  return {
    account: larkReplyAccount(APP),
    deliveryId,
    conversation: { source: 'lark', externalId: `${APP}:oc_${index}` },
    sessionId: 's1',
    epoch: 'e1',
    messageId: `m${index}`,
    queued: false,
    fill: { outcome: 'quiet', answerDeliveryId: deliveryId, filledAt: 1 }
  }
}

describe('LarkReplyDrainer', () => {
  it('keeps draining past the first page of owed rows in one drain call', async () => {
    const owed = Array.from({ length: 60 }, (_, i) => quietRow(i))
    const sent = new Set<string>()
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      readOwed: async (_account, _after, limit) =>
        owed.filter((row) => !sent.has(row.deliveryId)).slice(0, limit),
      fillOutcomes: async () => true,
      sent: async (keys) => {
        keys.forEach((key) => sent.add(key.deliveryId))
      }
    }
    const client = new LarkRestClient({ appId: APP, appSecret: 'sec_test_1', region: 'feishu' })
    const store = new LarkStateStore(':memory:')
    const drainer = new LarkReplyDrainer({
      stateStore: store,
      getClient: () => client,
      listConnectedAppIds: () => [APP],
      getBotNameForApp: () => 'Scout',
      replyJournal: () => journal,
      replyInThreadDisabled: new Set(),
      recallStatusCard: async () => {}
    })
    await drainer.drain(APP)
    expect(sent.size).toBe(60)
    store.close()
  })
})
