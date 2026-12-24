import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { connectorReplyTurnOutcome } from '../../shared/agent-session/journal/journal-connector-reply-turn'
import type { AgentTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkReplyAccount } from './lark-message-text'
import { LarkReplyDrainer } from './lark-reply-drainer'
import type { LarkReplyDrainerDeps } from './lark-reply-drainer-deps'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'
import { acquireStatusCardUpdate, deletePendingStatusCard } from './lark-status-card-patch'
import { bindStatusCardDrainerCallbacks, createLarkTurnUi } from './lark-status-cards'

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

  it('marks non-transient 4xx Feishu refusals done and dismisses their status cards while keeping rate limits, permission-pending, 5xx, auth, and codeless 4xx retrying', async () => {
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
        { httpStatus: 400, code: 230006, msg: 'bot ability is not activated' },
        { httpStatus: 400, code: 230050, msg: 'The reply message is not available' },
        { httpStatus: 400, code: 230004, msg: 'message not found' },
        { httpStatus: 400, code: 230025, msg: 'message content exceeds limit' },
        { httpStatus: 400, code: 230099, msg: 'Failed to create card content' },
        { httpStatus: 503, code: 99991401, msg: 'service unavailable' },
        { httpStatus: 400, code: 10003, msg: 'invalid app credentials' },
        { httpStatus: 400, code: 230049, msg: 'The message is being sent' }
      ],
      fileUploadErrors: [
        {
          httpStatus: 400,
          code: 99991672,
          msg: 'Access denied. One of the following scopes is required: [im:resource].'
        }
      ]
    })
    const makeRow = (
      id: string,
      chat: string,
      prose = `Reply ${id}`,
      outcome: 'answered' | 'no_answer' = 'answered'
    ): JournalConnectorReplyRow => ({
      account: larkReplyAccount(APP),
      deliveryId: id,
      conversation: { source: 'lark', externalId: `${APP}:${chat}` },
      sessionId: 's1',
      epoch: 'e1',
      messageId: id,
      queued: false,
      fill:
        outcome === 'answered'
          ? { outcome: 'answered', prose, answerDeliveryId: id, filledAt: 1 }
          : { outcome: 'no_answer', answerDeliveryId: id, filledAt: 1 }
    })
    const longProse = 'x'.repeat(26_000)
    const owed = [
      makeRow('d_01_perm_99991672', 'oc_perm1'),
      makeRow('d_02_perm_230027', 'oc_perm2'),
      makeRow('d_03_not_in_chat', 'oc_kicked'),
      makeRow('d_04_dissolved', 'oc_dissolved'),
      makeRow('d_05_rate_230020', 'oc_rate'),
      makeRow('d_06_proxy_403', 'oc_403'),
      makeRow('d_07_proxy_404', 'oc_404'),
      makeRow('d_08_bot_off', 'oc_off'),
      makeRow('d_09_file_perm', 'oc_file', longProse),
      makeRow('d_10_reply_230050', 'oc_230050'),
      makeRow('d_11_missing_230004', 'oc_230004'),
      makeRow('d_12_limit_230025', 'oc_230025'),
      makeRow('d_13_card_230099', 'oc_230099', '', 'no_answer'),
      makeRow('d_14_server_503', 'oc_503'),
      makeRow('d_15_auth_10003', 'oc_auth'),
      makeRow('d_16_sending_230049', 'oc_230049')
    ]
    const sent = new Set<string>()
    const journal: ConnectorReplyJournal = {
      read: async () => owed.filter((row) => !sent.has(`${row.account}:${row.deliveryId}`)),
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
    for (const row of owed.slice(9)) {
      store.upsertPendingStatusCard({
        appId: APP,
        externalId: row.conversation.externalId,
        messageId: `om_status_${row.deliveryId}`,
        deliveryIds: [row.deliveryId],
        createdAt: 1
      })
    }
    const client = new LarkRestClient({
      appId: APP,
      appSecret: 'sec_test_1',
      region: 'feishu',
      baseUrl: server.baseUrl
    })
    const turnUi = createLarkTurnUi({
      stateStore: store,
      getClient: () => client,
      replyInThreadDisabled: new Set(),
      now: () => 1,
      patchThrottleMs: 100
    })
    const drainer = new LarkReplyDrainer({
      stateStore: store,
      getClient: () => client,
      listConnectedAppIds: () => [APP],
      getBotNameForApp: () => 'Scout',
      replyJournal: () => journal,
      replyInThreadDisabled: new Set(),
      ...bindStatusCardDrainerCallbacks(turnUi, store),
      onSendOutcome: (_appId, outcome) => outcomes.push(outcome),
      retryBaseMs: 25
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await drainer.drain(APP)
      // Permanent 4xx refusals settle in a single drain and dismiss their status cards; only 99991672 flips card.
      for (const id of [
        'd_01_perm_99991672',
        'd_03_not_in_chat',
        'd_04_dissolved',
        'd_10_reply_230050',
        'd_11_missing_230004',
        'd_12_limit_230025',
        'd_13_card_230099'
      ]) {
        expect(sent.has(sentKey(id))).toBe(true)
        expect(store.hasPendingStatusCard(APP, `om_status_${id}`)).toBe(false)
      }
      expect(outcomes).toEqual(['missing_permission'])

      // 230027, frequency limit 230020, codeless 403/404, 230006, in-flight send 230049,
      // file-upload 99991672, 5xx, and auth errors stay owed and retry without flipping the app-wide card.
      for (const id of [
        'd_02_perm_230027',
        'd_05_rate_230020',
        'd_06_proxy_403',
        'd_07_proxy_404',
        'd_08_bot_off',
        'd_09_file_perm',
        'd_14_server_503',
        'd_15_auth_10003',
        'd_16_sending_230049'
      ]) {
        expect(sent.has(sentKey(id))).toBe(false)
      }
      expect(store.hasPendingStatusCard(APP, 'om_status_d_14_server_503')).toBe(true)
      expect(store.hasPendingStatusCard(APP, 'om_status_d_15_auth_10003')).toBe(true)
      expect(store.hasPendingStatusCard(APP, 'om_status_d_16_sending_230049')).toBe(true)

      // Scheduled retry delivers all 9 retried rows cleanly.
      await vi.waitFor(() => expect(sent.size).toBe(owed.length))
      for (const chat of [
        'oc_perm2',
        'oc_rate',
        'oc_403',
        'oc_404',
        'oc_off',
        'oc_file',
        'oc_503',
        'oc_auth',
        'oc_230049'
      ]) {
        expect(server.ops.map((op) => op.targetId)).toContain(chat)
      }
      expect(outcomes.at(-1)).toBe('sent')
    } finally {
      warnSpy.mockRestore()
      drainer.stop()
      store.close()
      await server.close()
    }
  })

  it('journals replies and delivers other chats without waiting for stalled reaction deletes, and caps deleteReaction retries and timeout', async () => {
    const order: string[] = []
    const deleteGate = Promise.withResolvers<void>()
    let deleteMode: 'hold' | '429' | 'hang' = 'hold'
    let deleteAttempts = 0
    const sleeps: number[] = []
    const jsonResp = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', ...headers }
      })

    const client = new LarkRestClient({
      appId: APP,
      appSecret: 'sec_test_1',
      region: 'lark',
      fetchImpl: async (input, init) => {
        const url = new URL(String(input))
        const method = init?.method ?? 'GET'
        if (url.pathname.includes('/tenant_access_token/')) {
          return jsonResp({ code: 0, tenant_access_token: 'tok-1', expire: 7200 })
        }
        if (method === 'DELETE' && url.pathname.includes('/reactions/')) {
          deleteAttempts += 1
          const msgId = url.pathname.split('/')[5] ?? ''
          order.push(`delete:${msgId}:start`)
          if (deleteMode === 'hold') {
            await deleteGate.promise
            order.push(`delete:${msgId}:end`)
            return jsonResp({ code: 0, data: {} })
          }
          if (deleteMode === '429') {
            return jsonResp({ code: 99991400, msg: 'rate limited' }, 429, {
              'x-ogw-ratelimit-reset': '1'
            })
          }
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('aborted', 'AbortError')),
              { once: true }
            )
          })
        }
        if (method === 'POST' && url.pathname.includes('/open-apis/im/v1/messages')) {
          const parsed: unknown = init?.body ? JSON.parse(String(init.body)) : null
          const receiveId =
            typeof parsed === 'object' &&
            parsed !== null &&
            'receive_id' in parsed &&
            typeof parsed.receive_id === 'string'
              ? parsed.receive_id
              : ''
          order.push(`send:${receiveId}`)
          return jsonResp({ code: 0, data: { message_id: `om_out_${order.length}` } })
        }
        return jsonResp({ code: 0, data: {} })
      },
      sleep: async (ms) => {
        sleeps.push(ms)
      }
    })

    const row = (id: string, chatId: string, prose: string): JournalConnectorReplyRow => ({
      account: larkReplyAccount(APP),
      deliveryId: id,
      conversation: { source: 'lark', externalId: `${APP}:${chatId}` },
      sessionId: `s-${chatId}`,
      epoch: 'e1',
      messageId: id,
      queued: false,
      fill: { outcome: 'answered', prose, answerDeliveryId: id, filledAt: 1 }
    })
    const owed = [row('om_a', 'oc_a', 'Answer A'), row('om_b', 'oc_b', 'Answer B')]
    const sent = new Set<string>()
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      readOwed: async (account, after, limit) =>
        owed
          .filter((r) => r.account === account && !sent.has(r.deliveryId))
          .filter((r) => after === null || r.deliveryId > after)
          .slice(0, limit),
      fillOutcomes: async () => true,
      sent: async (keys) => {
        for (const key of keys) {
          sent.add(key.deliveryId)
          order.push(`sent:${key.deliveryId}`)
        }
      }
    }
    const store = new LarkStateStore(':memory:')
    const drainer = new LarkReplyDrainer({
      stateStore: store,
      getClient: () => client,
      listConnectedAppIds: () => [APP],
      getBotNameForApp: () => 'Scout',
      replyJournal: () => journal,
      replyInThreadDisabled: new Set(),
      recallStatusCard: async () => {},
      clearAckReactions: async (_appId, messageIds) => {
        for (const id of messageIds) {
          await client.deleteReaction(id, `rx_${id}`)
        }
      }
    })

    try {
      // 1. Stalled DELETE on chat A must not block journal.sent(om_a) or chat B's reply.
      await drainer.drain(APP)
      await vi.waitFor(() => expect(order).toContain('delete:om_a:start'))
      expect(order.indexOf('sent:om_a')).toBeGreaterThan(-1)
      expect(order.indexOf('sent:om_a')).toBeLessThan(order.indexOf('delete:om_a:start'))
      expect(order).toContain('send:oc_b')
      expect(order).toContain('sent:om_b')
      expect(order).not.toContain('delete:om_a:end')

      deleteGate.resolve()
      await vi.waitFor(() => expect(order).toContain('delete:om_a:end'))

      // 2. deleteReaction must not retry 429s (maxRateLimitRetries: 0).
      deleteMode = '429'
      deleteAttempts = 0
      await expect(client.deleteReaction('om_429', 'rx_429')).rejects.toThrow(/rate limited/)
      expect(deleteAttempts).toBe(1)
      expect(sleeps).toEqual([])

      // 3. deleteReaction must abort at 5 s instead of the default 15 s transport timeout.
      deleteMode = 'hang'
      vi.useFakeTimers()
      try {
        const pending = client.deleteReaction('om_hang', 'rx_hang')
        const rejection = expect(pending).rejects.toThrow(/aborted/)
        await vi.advanceTimersByTimeAsync(5_000)
        await rejection
      } finally {
        vi.useRealTimers()
      }
    } finally {
      drainer.stop()
      store.close()
    }
  })

  it.each([
    ['success', 'Final answer text.', 'Done · 7s', 'Final answer text.', false],
    ['success', '', 'Done · 7s', null, false],
    [null, '', 'Done · 7s', null, false],
    [
      'failure',
      'Partial leaked text.',
      'Failed · 7s',
      'The agent on Orca stopped before it answered. Send again to retry.',
      false
    ],
    [
      'interruption',
      'Partial leaked text.',
      'Failed · 7s',
      'The agent on Orca stopped before it answered. Send again to retry.',
      false
    ],
    [
      'superseded',
      'Partial leaked text.',
      'Failed · 7s',
      'The agent on Orca stopped before it answered. Send again to retry.',
      false
    ],
    [
      'unconfirmed',
      'Partial leaked text.',
      'Failed · 7s',
      'The agent on Orca stopped before it answered. Send again to retry.',
      false
    ],
    ['cancellation', 'Partial leaked text.', 'Stopped · 7s', 'Stopped · 7s', false],
    [null, 'Final answer text.', 'Done · 7s', 'Final answer text.', false],
    ['cancellation', 'Partial leaked text.', 'Stopped · 7s', 'Stopped · 7s', true],
    [
      'superseded',
      'Partial leaked text.',
      'Failed · 7s',
      'The agent on Orca stopped before it answered. Send again to retry.',
      true
    ]
  ] as const)(
    'produces identical card outcomes on journalled and direct paths for stopReason=%s prose=%j (patchFails=%s)',
    async (stopReason: AgentTurnOutcome | null, prose, expectedFold, expectedText, patchFails) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const externalId = `${APP}:oc_dm_parity`
      const startedAt = 1_700_000_000_000
      const nowMs = 1_700_000_007_000

      const runPath = async (mode: 'journal' | 'direct') => {
        const patched: unknown[] = []
        const sent: unknown[] = []
        const deleted: string[] = []
        const client = new LarkRestClient({ appId: APP, appSecret: 'sec_test_1', region: 'lark' })
        vi.spyOn(client, 'patchCardMessage').mockImplementation(async (_id, card) => {
          if (patchFails) {
            throw new Error('patch failed')
          }
          patched.push(card)
        })
        vi.spyOn(client, 'sendMessage').mockImplementation(async (input) => {
          sent.push(input.content)
          return { messageId: `om_out_${sent.length}` }
        })
        vi.spyOn(client, 'deleteMessage').mockImplementation(async (id) => {
          deleted.push(id)
        })
        const store = new LarkStateStore(':memory:')
        const cardId = 'om_status_1'
        store.upsertPendingStatusCard({
          appId: APP,
          externalId,
          messageId: cardId,
          deliveryIds: ['d_1'],
          createdAt: startedAt
        })
        const resolved = connectorReplyTurnOutcome({
          outcome: stopReason ?? 'success',
          prose,
          bot: true
        })
        const journalOutcome = resolved.outcome === 'no_answer' ? 'quiet' : resolved.outcome
        const rows: JournalConnectorReplyRow[] =
          mode === 'journal'
            ? [
                {
                  account: larkReplyAccount(APP),
                  deliveryId: 'd_1',
                  conversation: { source: 'lark', externalId },
                  sessionId: 's1',
                  epoch: 'e1',
                  messageId: 'm1',
                  queued: false,
                  fill: {
                    outcome: journalOutcome,
                    answerDeliveryId: 'd_1',
                    ...(resolved.prose ? { prose: resolved.prose } : {}),
                    ...(journalOutcome === 'answered' ? { tookMs: nowMs - startedAt } : {}),
                    filledAt: nowMs
                  }
                }
              ]
            : []
        const journal: ConnectorReplyJournal = {
          read: async () => rows,
          readOwed: async () => rows,
          fillOutcomes: async () => true,
          sent: async () => {
            rows.length = 0
          }
        }
        const drainer = new LarkReplyDrainer({
          stateStore: store,
          getClient: () => client,
          listConnectedAppIds: () => [APP],
          getBotNameForApp: () => 'Scout',
          replyJournal: () => (mode === 'journal' ? journal : null),
          replyInThreadDisabled: new Set(),
          claimStatusCard: async () => ({
            messageId: cardId,
            alreadyPatched: false,
            createdAt: startedAt,
            release: acquireStatusCardUpdate(store, APP, cardId)
          }),
          recallStatusCard: async (c) => {
            await deletePendingStatusCard(c, store, APP, cardId)
          }
        })
        try {
          await (mode === 'journal'
            ? drainer.drain(APP)
            : drainer.handleTurnEnded(
                APP,
                {
                  kind: 'turn-ended',
                  conversation: { source: 'lark', externalId },
                  worktreeId: 'ws-1',
                  paneKey: 'pane:1',
                  turnId: 1,
                  stopReason,
                  origin: 'delivery',
                  ...(prose ? { lastAssistantMessage: prose } : {}),
                  at: nowMs
                },
                {
                  appId: APP,
                  botName: 'Scout',
                  chatId: 'oc_dm_parity',
                  isGroup: false,
                  deliveryIds: ['d_1'],
                  statusMessageId: cardId,
                  lastPatchedAt: startedAt,
                  startedAt
                },
                nowMs
              ))
          return { patched, sent, deleted }
        } finally {
          drainer.stop()
          store.close()
        }
      }

      const journalled = await runPath('journal')
      const direct = await runPath('direct')
      expect(direct).toEqual(journalled)

      if (expectedText === null) {
        expect(direct).toMatchObject({ sent: [], deleted: [] })
        expect(direct.patched).toHaveLength(1)
        expect(JSON.stringify(direct.patched[0])).toContain(expectedFold)
      } else if (patchFails) {
        expect(direct.patched).toEqual([])
        expect(direct.deleted).toEqual(['om_status_1'])
        expect(direct.sent).toHaveLength(1)
        expect(JSON.stringify(direct.sent[0])).toContain(expectedText)
        expect(JSON.stringify(direct.sent[0])).not.toContain('Partial leaked text.')
      } else {
        expect(direct.deleted).toEqual([])
        expect(direct.patched).toHaveLength(1)
        expect(JSON.stringify(direct.patched[0])).toContain(expectedFold)
        if (stopReason === 'cancellation') {
          expect(direct.sent).toEqual([])
          expect(JSON.stringify(direct.patched[0])).toContain(expectedText)
          expect(JSON.stringify(direct.patched[0])).not.toContain('Stopped on Orca.')
        } else {
          expect(direct.sent).toHaveLength(1)
          expect(JSON.stringify(direct.sent[0])).toContain(expectedText)
          expect(JSON.stringify(direct.sent[0])).not.toContain('Partial leaked text.')
        }
      }
    }
  )
})
