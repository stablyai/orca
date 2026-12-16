import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { FakeLarkServer } from './__tests__/fake-lark-server'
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

const sentKey = (deliveryId: string, appId = APP): string =>
  `${larkReplyAccount(appId)}:${deliveryId}`

function createDrainer(
  owed: JournalConnectorReplyRow[],
  options: Partial<Pick<LarkReplyDrainerDeps, 'recallStatusCard' | 'retryBaseMs'>> & {
    appIds?: string[]
  } = {}
) {
  const sent = new Set<string>()
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    readOwed: async (account, after, limit) =>
      owed
        .filter((row) => row.account === account && !sent.has(`${account}:${row.deliveryId}`))
        .filter((row) => after === null || row.deliveryId > after)
        .slice(0, limit),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      keys.forEach((key) => sent.add(`${key.account}:${key.deliveryId}`))
    }
  }
  const store = new LarkStateStore(':memory:')
  const drainer = new LarkReplyDrainer({
    stateStore: store,
    getClient: (appId) => new LarkRestClient({ appId, appSecret: 'sec_test_1', region: 'feishu' }),
    listConnectedAppIds: () => options.appIds ?? [APP],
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

      expect(sent.has(sentKey('d0001'))).toBe(true)
      expect(sent.has(sentKey('d0000'))).toBe(false)
      await vi.advanceTimersByTimeAsync(60)
      expect(sent.has(sentKey('d0000'))).toBe(true)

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

    expect(sent.has(sentKey('d0000'))).toBe(true)
    expect(sent.has(sentKey('d0001'))).toBe(false)
    store.close()
  })

  it("drains another app's row that shares a delivery id with one in flight", async () => {
    // Two apps in one group chat receive the same Lark message, so both rows share its id.
    const shared = (appId: string): JournalConnectorReplyRow => ({
      ...quietRow(0),
      account: larkReplyAccount(appId),
      deliveryId: 'om_shared',
      conversation: { source: 'lark', externalId: `${appId}:oc_group` },
      fill: { outcome: 'quiet', answerDeliveryId: 'om_shared', filledAt: 1 }
    })
    const gate = Promise.withResolvers<void>()
    const { drainer, sent, store } = createDrainer([shared(APP), shared(OTHER_APP)], {
      appIds: [APP, OTHER_APP],
      recallStatusCard: async (_client, externalId) => {
        if (externalId.startsWith(APP)) {
          await gate.promise
        }
      }
    })

    const draining = drainer.drain()
    await vi.waitFor(() => expect(sent.has(sentKey('om_shared', OTHER_APP))).toBe(true))
    gate.resolve()
    await draining

    expect(sent.has(sentKey('om_shared'))).toBe(true)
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

    expect(sent.has(sentKey('d0050'))).toBe(true)
    expect(sent.has(sentKey('d0000'))).toBe(false)
    drainer.stop()
    store.close()
  })

  it('delivers no_answer outcomes as grey Card 2.0 subtext notes', async () => {
    const sentMessages: { msgType: string; content: unknown }[] = []
    const sent = new Set<string>()
    const rows: JournalConnectorReplyRow[] = [
      {
        account: larkReplyAccount(APP),
        deliveryId: 'd_empty',
        conversation: { source: 'lark', externalId: `${APP}:oc_dm_1` },
        sessionId: 's1',
        epoch: 'e1',
        messageId: 'm1',
        queued: false,
        fill: { outcome: 'no_answer', answerDeliveryId: 'd_empty', filledAt: 1 }
      },
      {
        account: larkReplyAccount(APP),
        deliveryId: 'd_empty_tools',
        conversation: { source: 'lark', externalId: `${APP}:oc_dm_2` },
        sessionId: 's1',
        epoch: 'e1',
        messageId: 'm2',
        queued: false,
        fill: {
          outcome: 'no_answer',
          answerDeliveryId: 'd_empty_tools',
          filledAt: 2,
          toolsRan: true
        }
      }
    ]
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
    const client = new LarkRestClient({ appId: APP, appSecret: 'sec_test_1', region: 'feishu' })
    vi.spyOn(client, 'sendMessage').mockImplementation(async (input) => {
      sentMessages.push({ msgType: input.msgType, content: input.content })
      return { messageId: `om_${sentMessages.length}` }
    })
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

    expect(sentMessages).toEqual([
      {
        msgType: 'interactive',
        content: {
          schema: '2.0',
          config: {
            wide_screen_mode: true,
            update_multi: true,
            summary: { content: 'No reply was written. Ask again if you still need one.' }
          },
          body: {
            elements: [
              {
                tag: 'markdown',
                content:
                  '<font color="grey">No reply was written. Ask again if you still need one.</font>'
              }
            ]
          }
        }
      },
      {
        msgType: 'interactive',
        content: {
          schema: '2.0',
          config: {
            wide_screen_mode: true,
            update_multi: true,
            summary: {
              content:
                'No reply was written. Ask again if you still need one. Some actions may have run; check before asking again.'
            }
          },
          body: {
            elements: [
              {
                tag: 'markdown',
                content:
                  '<font color="grey">No reply was written. Ask again if you still need one. Some actions may have run; check before asking again.</font>'
              }
            ]
          }
        }
      }
    ])
    expect(sent.has(sentKey('d_empty'))).toBe(true)
    expect(sent.has(sentKey('d_empty_tools'))).toBe(true)
    drainer.stop()
    store.close()
  })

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

      // Retry of the same long delivery ids sends the exact same hashed uuid for idempotency.
      await drainOnce()
      const allOps = server.ops.filter((op) => op.kind === 'reply' || op.kind === 'send')
      expect(allOps).toHaveLength(4)
      expect(allOps[2]!.uuid).toBe(firstOps[0]!.uuid)
      expect(allOps[3]!.uuid).toBe(firstOps[1]!.uuid)
    } finally {
      store.close()
      await server.close()
    }
  })
})
