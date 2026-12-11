import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { larkReplyAccount, LarkReplyDrainer, type LarkReplyDrainerDeps } from './lark-reply-drainer'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP = 'cli_a1b2c3d4e5f60001'
const OTHER_APP = 'cli_a1b2c3d4e5f60002'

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

function createDrainer(
  owed: JournalConnectorReplyRow[],
  options: Partial<Pick<LarkReplyDrainerDeps, 'recallStatusCard' | 'retryBaseMs'>> = {}
) {
  const sent = new Set<string>()
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    readOwed: async (_account, after, limit) =>
      owed
        .filter((row) => !sent.has(row.deliveryId))
        .filter((row) => after === null || row.deliveryId > after)
        .slice(0, limit),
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
    recallStatusCard: options.recallStatusCard ?? (async () => {}),
    retryBaseMs: options.retryBaseMs
  })
  return { drainer, sent, store }
}

describe('LarkReplyDrainer', () => {
  it('keeps draining past the first page of owed rows in one drain call', async () => {
    const { drainer, sent, store } = createDrainer(
      Array.from({ length: 60 }, (_, i) => quietRow(i))
    )
    await drainer.drain(APP)
    expect(sent.size).toBe(60)
    store.close()
  })

  it('keeps draining and retrying one app when clearApp runs for a different app', async () => {
    vi.useFakeTimers()
    try {
      const recallStarted = Promise.withResolvers<void>()
      const recallGate = Promise.withResolvers<void>()
      let failFirstRecall = true
      const { drainer, sent, store } = createDrainer([quietRow(0), quietRow(1)], {
        retryBaseMs: 50,
        recallStatusCard: async (_client, externalId) => {
          if (externalId === `${APP}:oc_0` && failFirstRecall) {
            failFirstRecall = false
            recallStarted.resolve()
            await recallGate.promise
            throw new Error('transient network error')
          }
        }
      })

      const firstDrain = drainer.drain(APP)
      await recallStarted.promise
      drainer.clearApp(OTHER_APP)
      recallGate.resolve()
      await firstDrain

      expect(sent.has('d0001')).toBe(true)
      expect(sent.has('d0000')).toBe(false)
      await vi.advanceTimersByTimeAsync(60)
      expect(sent.has('d0000')).toBe(true)

      drainer.stop()
      store.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it("cancels the cleared app's own in-flight drain", async () => {
    const recallStarted = Promise.withResolvers<void>()
    const recallGate = Promise.withResolvers<void>()
    const { drainer, sent, store } = createDrainer([quietRow(0), quietRow(1)], {
      recallStatusCard: async (_client, externalId) => {
        if (externalId === `${APP}:oc_0`) {
          recallStarted.resolve()
          await recallGate.promise
        }
      }
    })

    const drainPromise = drainer.drain(APP)
    await recallStarted.promise
    drainer.clearApp(APP)
    recallGate.resolve()
    await drainPromise

    expect(sent.has('d0000')).toBe(true)
    expect(sent.has('d0001')).toBe(false)
    store.close()
  })

  it('delivers later replies while a full page of earlier replies keeps failing', async () => {
    const { drainer, sent, store } = createDrainer(
      Array.from({ length: 51 }, (_, i) => quietRow(i)),
      {
        recallStatusCard: async (_client, externalId) => {
          if (externalId !== `${APP}:oc_50`) {
            throw new Error('bot left the chat')
          }
        }
      }
    )

    await drainer.drain(APP)

    expect(sent.has('d0050')).toBe(true)
    expect(sent.has('d0000')).toBe(false)
    drainer.stop()
    store.close()
  })
})
