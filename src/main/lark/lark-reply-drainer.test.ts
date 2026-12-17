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

  it('marks permanent Feishu refusals done without retrying, while retrying transient errors', async () => {
    const server = new FakeLarkServer()
    await server.start()
    const sendErrors: { httpStatus: number; code: number; msg: string }[] = [
      {
        httpStatus: 400,
        code: 99991672,
        msg: 'Access denied. One of the following scopes is required: [im:message:send_as_bot].'
      },
      { httpStatus: 400, code: 230002, msg: 'The bot can not be outside the group' },
      { httpStatus: 400, code: 230001, msg: 'Your request contains an invalid request parameter' },
      { httpStatus: 500, code: 99991401, msg: 'internal server error' }
    ]
    server.registerApp({
      appId: APP,
      appSecret: 'sec_test_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      sendErrors
    })
    const answerRow = (id: string, chat: string): JournalConnectorReplyRow => ({
      account: larkReplyAccount(APP),
      deliveryId: id,
      conversation: { source: 'lark', externalId: `${APP}:${chat}` },
      sessionId: 's1',
      epoch: 'e1',
      messageId: id,
      queued: false,
      fill: { outcome: 'answered', prose: `Reply ${id}`, answerDeliveryId: id, filledAt: 1 }
    })
    const owed = [
      answerRow('d_perm', 'oc_perm'),
      answerRow('d_not_in_chat', 'oc_kicked'),
      answerRow('d_bad_chat', 'oc_invalid'),
      answerRow('d_transient', 'oc_ok')
    ]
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
    const outcomes: string[] = []
    const store = new LarkStateStore(':memory:')
    const client = new LarkRestClient({
      appId: APP,
      appSecret: 'sec_test_1',
      region: 'feishu',
      baseUrl: server.baseUrl
    })
    const drainer = new LarkReplyDrainer({
      stateStore: store,
      getClient: () => client,
      listConnectedAppIds: () => [APP],
      getBotNameForApp: () => 'Scout',
      replyJournal: () => journal,
      replyInThreadDisabled: new Set(),
      recallStatusCard: async () => {},
      onSendOutcome: (_appId, outcome) => outcomes.push(outcome),
      retryBaseMs: 25
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await drainer.drain(APP)
      // All three permanent refusals were marked done on first pass; only the 500 stays owed.
      expect(sent.has(sentKey('d_perm'))).toBe(true)
      expect(sent.has(sentKey('d_not_in_chat'))).toBe(true)
      expect(sent.has(sentKey('d_bad_chat'))).toBe(true)
      expect(sent.has(sentKey('d_transient'))).toBe(false)
      expect(outcomes).toEqual(['missing_permission'])

      // Scheduled retry delivers the transient 500 row and reports 'sent'.
      await vi.waitFor(() => expect(sent.has(sentKey('d_transient'))).toBe(true))
      expect(outcomes).toEqual(['missing_permission', 'sent'])
      expect(server.ops).toHaveLength(1)
      expect(server.ops[0]?.targetId).toBe('oc_ok')
    } finally {
      warnSpy.mockRestore()
      drainer.stop()
      store.close()
      await server.close()
    }
  })
})
