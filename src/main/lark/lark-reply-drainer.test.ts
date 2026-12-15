import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ActiveLarkTurnUi } from './lark-bridge-delivery'
import { larkReplyAccount, LarkReplyDrainer, type LarkReplyDrainerDeps } from './lark-reply-drainer'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'
import { bindStatusCardDrainerCallbacks } from './lark-status-cards'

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

  it('does not ack or delete a patched answer on restart when stopped while PATCH is in flight', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const dir = mkdtempSync(join(tmpdir(), 'lark-stop-during-patch-'))
    const statePath = join(dir, 'lark-state.json')
    const externalId = `${APP}:oc_dm_stop`
    const account = larkReplyAccount(APP)
    const rows: JournalConnectorReplyRow[] = [
      {
        account,
        deliveryId: 'om_msg_stop',
        conversation: { source: 'lark', externalId },
        sessionId: 's1',
        epoch: 'e1',
        messageId: 'm_stop',
        queued: false,
        fill: {
          outcome: 'answered',
          answerDeliveryId: 'om_msg_stop',
          prose: 'Answer delivered while stopping.',
          tookMs: 2_000,
          filledAt: 1_700_000_002_000
        }
      }
    ]
    const journal: ConnectorReplyJournal = {
      read: async (_sessionId, options) => {
        if (options?.keys) {
          const wanted = new Set(options.keys.map((k) => `${k.account}\0${k.deliveryId}`))
          return rows.filter((row) => wanted.has(`${row.account}\0${row.deliveryId}`))
        }
        return [...rows]
      },
      readOwed: async (acct, after, limit) =>
        rows
          .filter((row) => row.account === acct && row.fill !== undefined)
          .filter((row) => after === null || row.deliveryId > after)
          .slice(0, limit),
      fillOutcomes: async () => true,
      sent: async (keys) => {
        for (const key of keys) {
          const idx = rows.findIndex(
            (row) => row.account === key.account && row.deliveryId === key.deliveryId
          )
          if (idx !== -1) {
            rows.splice(idx, 1)
          }
        }
      }
    }

    const patchStarted = Promise.withResolvers<void>()
    const patchGate = Promise.withResolvers<void>()
    const patched: string[] = []
    const deleted: string[] = []
    const sentMessages: string[] = []
    const client = new LarkRestClient({ appId: APP, appSecret: 'sec_test_1', region: 'feishu' })
    vi.spyOn(client, 'patchCardMessage').mockImplementation(async (messageId) => {
      patched.push(messageId)
      if (patched.length === 1) {
        patchStarted.resolve()
        await patchGate.promise
      }
    })
    vi.spyOn(client, 'deleteMessage').mockImplementation(async (messageId) => {
      deleted.push(messageId)
    })
    vi.spyOn(client, 'sendMessage').mockImplementation(async (input) => {
      sentMessages.push(input.receiveId)
      return { messageId: 'om_fallback' }
    })

    const makeDrainer = (store: LarkStateStore) =>
      new LarkReplyDrainer({
        stateStore: store,
        getClient: () => client,
        listConnectedAppIds: () => [APP],
        getBotNameForApp: () => 'Scout',
        replyJournal: () => journal,
        replyInThreadDisabled: new Set(),
        ...bindStatusCardDrainerCallbacks(new Map<string, ActiveLarkTurnUi[]>(), store)
      })

    try {
      const store1 = new LarkStateStore(statePath)
      await store1.load()
      store1.upsertPendingStatusCard({
        appId: APP,
        externalId,
        messageId: 'om_card_stop',
        deliveryIds: ['om_msg_stop'],
        createdAt: 1_700_000_000_000
      })
      await store1.flush()

      const drainer1 = makeDrainer(store1)
      const firstDrain = drainer1.drain(APP)
      await patchStarted.promise
      // Host stops while the final PATCH is in flight: drainer stops and store closes.
      drainer1.stop()
      store1.close()
      patchGate.resolve()
      await firstDrain

      // Confirmation could not be flushed to the closed store, so the row must stay owed (unacked).
      expect(rows).toHaveLength(1)
      expect(deleted).toEqual([])
      expect(sentMessages).toEqual([])

      // Reopen the persisted state file and drain again: answer is re-patched in place, acked, and never deleted.
      const store2 = new LarkStateStore(statePath)
      await store2.load()
      const drainer2 = makeDrainer(store2)
      await drainer2.drain(APP)
      await store2.flush()

      expect(rows).toEqual([])
      expect(deleted).toEqual([])
      expect(sentMessages).toEqual([])
      expect(patched).toEqual(['om_card_stop', 'om_card_stop'])
      expect(store2.listPendingStatusCards(APP)).toEqual([])
      drainer2.stop()
      store2.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
