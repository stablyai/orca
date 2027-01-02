import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkReplyAccount } from './lark-message-text'
import { LarkReplyDrainer } from './lark-reply-drainer'
import type { LarkReplyDrainerDeps } from './lark-reply-drainer-deps'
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
  return { drainer, sent, store, journal }
}

describe('LarkReplyDrainer', () => {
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

  it('sends a reply saved at any moment around the end of a drain, once', async () => {
    for (let ticks = 0; ticks <= 30; ticks++) {
      const owed: JournalConnectorReplyRow[] = []
      const { drainer, sent, store, journal } = createDrainer(owed)
      const read = journal.readOwed
      const markSent = vi.spyOn(journal, 'sent')
      const saved = Promise.withResolvers<void>()
      journal.readOwed = async (...args) => {
        const page = await read(...args)
        if (owed.length === 0) {
          journal.readOwed = read
          void (async () => {
            for (let tick = 0; tick < ticks; tick++) {
              await Promise.resolve()
            }
            owed.push(quietRow(0))
            void drainer.drain(APP)
            saved.resolve()
          })()
        }
        return page
      }

      void drainer.drain(APP)
      await saved.promise
      await new Promise((resolve) => setImmediate(resolve))
      expect({ ticks, sent: [...sent], marks: markSent.mock.calls.length }).toEqual({
        ticks,
        sent: [sentKey('d0000')],
        marks: 1
      })
      drainer.stop()
      store.close()
    }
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

  it('marks documented permanent Feishu refusals done and keeps retrying rate limits, file-upload scope refusals, and codeless 403/404', async () => {
    const server = new FakeLarkServer()
    await server.start()
    server.registerApp({
      appId: APP,
      appSecret: 'sec_test_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      sendErrors: [
        {
          httpStatus: 400,
          code: 99991672,
          msg: 'Access denied. One of the following scopes is required: [im:message:send_as_bot].'
        },
        { httpStatus: 400, code: 230027, msg: 'Lack of necessary permissions' },
        { httpStatus: 400, code: 230002, msg: 'The bot can not be outside the group' },
        { httpStatus: 400, code: 232009, msg: 'chat already dissolved' },
        { httpStatus: 400, code: 230020, msg: 'This operation triggers the frequency limit.' },
        { httpStatus: 403, code: null, msg: 'Forbidden', rawBody: '<html>Proxy 403</html>' },
        { httpStatus: 404, code: null, msg: 'Not Found', rawBody: '<html>Proxy 404</html>' },
        { httpStatus: 400, code: 230006, msg: 'bot ability is not activated' }
      ],
      fileUploadErrors: [
        {
          httpStatus: 400,
          code: 99991672,
          msg: 'Access denied. One of the following scopes is required: [im:resource].'
        }
      ]
    })
    const answerRow = (
      id: string,
      chat: string,
      prose = `Reply ${id}`
    ): JournalConnectorReplyRow => ({
      account: larkReplyAccount(APP),
      deliveryId: id,
      conversation: { source: 'lark', externalId: `${APP}:${chat}` },
      sessionId: 's1',
      epoch: 'e1',
      messageId: id,
      queued: false,
      fill: { outcome: 'answered', prose, answerDeliveryId: id, filledAt: 1 }
    })
    const longProse = 'x'.repeat(26_000)
    const owed = [
      answerRow('d_01_perm_99991672', 'oc_perm1'),
      answerRow('d_02_perm_230027', 'oc_perm2'),
      answerRow('d_03_not_in_chat', 'oc_kicked'),
      answerRow('d_04_dissolved', 'oc_dissolved'),
      answerRow('d_05_rate_230020', 'oc_rate'),
      answerRow('d_06_proxy_403', 'oc_403'),
      answerRow('d_07_proxy_404', 'oc_404'),
      answerRow('d_08_bot_off', 'oc_off'),
      answerRow('d_09_file_perm', 'oc_file', longProse)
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
      // Documented permanent refusals are marked done immediately; only 99991672 flips card.
      expect(sent.has(sentKey('d_01_perm_99991672'))).toBe(true)
      expect(sent.has(sentKey('d_03_not_in_chat'))).toBe(true)
      expect(sent.has(sentKey('d_04_dissolved'))).toBe(true)
      expect(outcomes).toEqual(['missing_permission'])

      // 230027 (can be external-group capability), rate limit 230020, codeless 403/404, 230006,
      // and file-upload 99991672 stay owed and retry without flipping the app-wide card.
      for (const id of [
        'd_02_perm_230027',
        'd_05_rate_230020',
        'd_06_proxy_403',
        'd_07_proxy_404',
        'd_08_bot_off',
        'd_09_file_perm'
      ]) {
        expect(sent.has(sentKey(id))).toBe(false)
      }

      // Scheduled retry delivers all 6 retried rows cleanly.
      await vi.waitFor(() => expect(sent.size).toBe(owed.length))
      expect(server.ops.map((op) => op.targetId)).toContain('oc_perm2')
      expect(server.ops.map((op) => op.targetId)).toContain('oc_rate')
      expect(server.ops.map((op) => op.targetId)).toContain('oc_403')
      expect(server.ops.map((op) => op.targetId)).toContain('oc_404')
      expect(server.ops.map((op) => op.targetId)).toContain('oc_off')
      expect(server.ops.map((op) => op.targetId)).toContain('oc_file')
      expect(outcomes.at(-1)).toBe('sent')
    } finally {
      warnSpy.mockRestore()
      drainer.stop()
      store.close()
      await server.close()
    }
  })
})
