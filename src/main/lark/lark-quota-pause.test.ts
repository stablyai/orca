import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { refused } from '../external-conversations/external-conversation-types'
import {
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'
import { larkReplyAccount } from './lark-message-text'
import { LarkQuotaPause } from './lark-quota-pause'
import { LarkReplyDrainer } from './lark-reply-drainer'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'
import { acquireStatusCardUpdate } from './lark-status-card-patch'
import { bindStatusCardDrainerCallbacks, createLarkTurnUi } from './lark-status-cards'

const HOUR_MS = 60 * 60 * 1_000

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('Feishu/Lark monthly API quota pause (99991403)', () => {
  it('pauses on 99991403 with 1h/2h/4h/6h backoff, blocks wakes and sends, logs once per pause, delivers saved replies after resume, keeps another app unaffected, and resets after success', async () => {
    vi.useFakeTimers()
    const startMs = Date.UTC(2026, 11, 18, 0, 0, 0)
    vi.setSystemTime(startMs)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    warnSpy.mockClear()
    const quotaApp = 'cli_quota_app_0001'
    const otherApp = 'cli_quota_app_0002'
    const secret = 'sec_never_log_me'
    let serverMode: 'quota' | 'ok' = 'quota'
    const calls: string[] = []
    const otherCalls: string[] = []
    const sleeps: number[] = []

    const client = new LarkRestClient({
      appId: quotaApp,
      appSecret: secret,
      region: 'feishu',
      fetchImpl: async (input, init) => {
        const url = new URL(String(input))
        const method = init?.method ?? 'GET'
        if (url.pathname.includes('/tenant_access_token/')) {
          return jsonResp({ code: 0, tenant_access_token: 'tok_quota', expire: 7200 })
        }
        calls.push(`${method} ${url.pathname}`)
        if (serverMode === 'quota') {
          return jsonResp({ code: 99991403, msg: 'monthly api quota exceeded' }, 429)
        }
        return jsonResp({ code: 0, data: { message_id: `om_out_${calls.length}` } })
      },
      sleep: async (ms) => {
        sleeps.push(ms)
      }
    })
    const otherClient = new LarkRestClient({
      appId: otherApp,
      appSecret: 'sec_other',
      region: 'feishu',
      fetchImpl: async (input, init) => {
        const url = new URL(String(input))
        if (url.pathname.includes('/tenant_access_token/')) {
          return jsonResp({ code: 0, tenant_access_token: 'tok_other', expire: 7200 })
        }
        otherCalls.push(`${init?.method ?? 'GET'} ${url.pathname}`)
        return jsonResp({ code: 0, data: { message_id: `om_other_${otherCalls.length}` } })
      }
    })

    const makeRow = (
      id: string,
      chatId: string,
      prose: string,
      appId = quotaApp
    ): JournalConnectorReplyRow => ({
      account: larkReplyAccount(appId),
      deliveryId: id,
      conversation: { source: 'lark', externalId: `${appId}:${chatId}` },
      sessionId: `s_${id}`,
      epoch: 'e1',
      messageId: id,
      queued: false,
      fill: { outcome: 'answered', prose, answerDeliveryId: id, filledAt: startMs }
    })

    const owed = [
      makeRow('d_q1', 'oc_qchat_1', 'First saved reply'),
      makeRow('d_q2', 'oc_qchat_2', 'Second saved reply'),
      makeRow('d_other', 'oc_other_1', 'Other app reply', otherApp)
    ]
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
        keys.forEach((k) => sent.add(k.deliveryId))
      }
    }

    const store = new LarkStateStore(':memory:')
    const statusCardId = 'om_status_q1'
    store.upsertPendingStatusCard({
      appId: quotaApp,
      externalId: `${quotaApp}:oc_qchat_1`,
      messageId: statusCardId,
      deliveryIds: ['d_q1'],
      createdAt: startMs
    })
    const sweepSpy = vi.fn(async () => {})
    const drainer = new LarkReplyDrainer({
      stateStore: store,
      getClient: (id) => (id === quotaApp ? client : id === otherApp ? otherClient : null),
      listConnectedAppIds: () => [quotaApp, otherApp],
      getBotNameForApp: () => 'Scout',
      replyJournal: () => journal,
      replyInThreadDisabled: new Set(),
      claimStatusCard: async (_c, extId, _ids, answerId) => {
        const card = store.listPendingStatusCards(quotaApp, extId)[0]
        if (!card) {
          return undefined
        }
        return {
          messageId: card.messageId,
          alreadyPatched: Boolean(card.patchConfirmed && card.patchedAnswerDeliveryId === answerId),
          alreadyFolded: Boolean(
            card.patchConfirmed && card.patchFolded && card.patchedAnswerDeliveryId === answerId
          ),
          createdAt: card.createdAt,
          release: acquireStatusCardUpdate(store, quotaApp, card.messageId)
        }
      },
      recallStatusCard: async () => {},
      sweepOrphanStatusCards: sweepSpy
    })

    const quotaLogs = () =>
      warnSpy.mock.calls.filter((call) => String(call[0]).includes('monthly API quota'))

    try {
      // 1. First 99991403 on status-card PATCH: 0 retries, no delete/send fallback, drain stops.
      await drainer.drain(quotaApp)
      expect(calls).toEqual([`PATCH /open-apis/im/v1/messages/${statusCardId}`])
      expect(sleeps).toEqual([])
      expect(sent.size).toBe(0)
      expect(sweepSpy).not.toHaveBeenCalled()
      expect(store.hasPendingStatusCard(quotaApp, statusCardId)).toBe(true)
      expect(quotaLogs()).toHaveLength(1)
      expect(quotaLogs()[0]?.[1]).toEqual({
        appId: quotaApp,
        code: 99991403,
        resumeAt: new Date(startMs + 1 * HOUR_MS).toISOString()
      })
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(secret)

      // 2. Wakes, new saved replies, and direct turn-end calls hit Feishu 0 times while paused;
      // another app keeps sending normally.
      owed.push(makeRow('d_q3', 'oc_qchat_3', 'Queued during pause'))
      await drainer.drain(quotaApp)
      await drainer.drain()
      expect(sent.has('d_other')).toBe(true)
      expect(otherCalls).toHaveLength(1)
      await drainer.handleTurnEnded(
        quotaApp,
        {
          kind: 'turn-ended',
          conversation: { source: 'lark', externalId: `${quotaApp}:oc_qchat_direct` },
          worktreeId: 'ws-1',
          paneKey: 'pane:1',
          turnId: 1,
          stopReason: 'success',
          origin: 'delivery',
          lastAssistantMessage: 'Direct reply blocked during pause',
          at: startMs + 60_000
        },
        undefined,
        startMs + 60_000
      )
      await vi.advanceTimersByTimeAsync(1 * HOUR_MS - 1)
      expect(calls).toHaveLength(1)
      expect(quotaLogs()).toHaveLength(1)

      // 3. Backoff ladder grows 1h -> 2h -> 4h -> 6h -> 6h (one probe & one log per pause).
      const expectedNextWaitsHours = [2, 4, 6, 6]
      let elapsedMs = 1 * HOUR_MS - 1
      for (const [idx, nextHours] of expectedNextWaitsHours.entries()) {
        const expectedCallsBefore = idx + 1
        await vi.advanceTimersByTimeAsync(1)
        elapsedMs += 1
        expect(calls).toHaveLength(expectedCallsBefore + 1)
        expect(quotaLogs()).toHaveLength(expectedCallsBefore + 1)
        expect(quotaLogs().at(-1)?.[1]).toEqual({
          appId: quotaApp,
          code: 99991403,
          resumeAt: new Date(startMs + elapsedMs + nextHours * HOUR_MS).toISOString()
        })

        await drainer.drain(quotaApp)
        await vi.advanceTimersByTimeAsync(nextHours * HOUR_MS - 1)
        elapsedMs += nextHours * HOUR_MS - 1
        expect(calls).toHaveLength(expectedCallsBefore + 1)
      }

      // 4. Quota recovers: crossing the 6h boundary folds the saved status card and posts all saved replies.
      serverMode = 'ok'
      await vi.advanceTimersByTimeAsync(1)
      expect(sent).toEqual(new Set(['d_other', 'd_q1', 'd_q2', 'd_q3']))
      expect(
        calls.filter((c) => c.startsWith(`PATCH /open-apis/im/v1/messages/${statusCardId}`))
      ).toHaveLength(6)
      expect(calls.filter((c) => c.startsWith('POST /open-apis/im/v1/messages'))).toHaveLength(3)

      // 5. Successful send reset the backoff: next 99991403 pauses for 1h (not 6h).
      serverMode = 'quota'
      const resetStartMs = Date.now()
      const callsBeforeReset = calls.length
      const logsBeforeReset = quotaLogs().length
      owed.push(makeRow('d_q4', 'oc_qchat_4', 'After reset'))
      await drainer.drain(quotaApp)
      expect(calls).toHaveLength(callsBeforeReset + 1)
      expect(quotaLogs()).toHaveLength(logsBeforeReset + 1)
      expect(quotaLogs().at(-1)?.[1]).toEqual({
        appId: quotaApp,
        code: 99991403,
        resumeAt: new Date(resetStartMs + 1 * HOUR_MS).toISOString()
      })
      await vi.advanceTimersByTimeAsync(1 * HOUR_MS - 1)
      expect(calls).toHaveLength(callsBeforeReset + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(calls).toHaveLength(callsBeforeReset + 2)
    } finally {
      warnSpy.mockRestore()
      drainer.stop()
      store.close()
      vi.useRealTimers()
    }
  })

  it('reports a call that works again at once, also when sleep held the timer back', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      let clock = 0
      const reported: boolean[] = []
      const pause = new LarkQuotaPause(
        'cli_sleep_app',
        () => clock,
        () => reported.push(pause.delayMs() !== null)
      )
      const refuse = () =>
        pause.run(() => Promise.reject(Object.assign(new Error('quota'), { code: 99991403 })))
      await expect(refuse()).rejects.toThrow('quota')
      clock = 2 * HOUR_MS
      await expect(refuse()).rejects.toThrow('quota')
      expect(reported).toEqual([true, true])

      clock = 5 * HOUR_MS
      await pause.run(async () => 'sent')
      expect(reported).toEqual([true, true, false])
      await pause.run(async () => 'sent')
      await vi.advanceTimersByTimeAsync(3 * HOUR_MS)
      expect(reported).toEqual([true, true, false])
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends every answer a three-day pause held back exactly once, also after a restart', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 11, 18))
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const [app, secondApp] = ['cli_held_app_0001', 'cli_held_app_0002']
    let overQuota = true
    const posted: string[] = []
    const patched: string[] = []
    const deleted: string[] = []
    const clientOf = (appId: string) =>
      new LarkRestClient({
        appId,
        appSecret: 'sec_held',
        region: 'feishu',
        fetchImpl: async (input, init) => {
          if (String(input).includes('/tenant_access_token/')) {
            return jsonResp({ code: 0, tenant_access_token: 'tok_held', expire: 7200 })
          }
          const method = init?.method
          if (overQuota && appId === app && method !== 'PATCH') {
            return jsonResp({ code: 99991403, msg: 'monthly api quota exceeded' }, 429)
          }
          if (method === 'DELETE') {
            deleted.push(String(input))
          } else if (method === 'POST') {
            posted.push(String(init?.body))
          } else if (method === 'PATCH') {
            patched.push(String(init?.body))
          }
          return jsonResp({ code: 0, data: { message_id: `om_held_${posted.length}` } })
        }
      })
    let rows: JournalConnectorReplyRow[] = []
    const owe = (id: string, prose: string, container: string, ageHours = 0, appId = app) =>
      rows.push({
        account: larkReplyAccount(appId),
        deliveryId: id,
        conversation: { source: 'lark', externalId: `${appId}:${container}` },
        sessionId: `s_${id}`,
        epoch: 'e1',
        messageId: id,
        queued: false,
        fill: {
          outcome: 'answered',
          prose,
          answerDeliveryId: id,
          filledAt: Date.now() - ageHours * HOUR_MS
        }
      })
    const journal: ConnectorReplyJournal = {
      read: async () => rows,
      readOwed: async (account, after, limit) =>
        rows
          .filter((r) => r.account === account && (after === null || r.deliveryId > after))
          .slice(0, limit),
      fillOutcomes: async () => true,
      sent: async (keys) => {
        const ids = new Set(keys.map((k) => k.deliveryId))
        rows = rows.filter((r) => !ids.has(r.deliveryId))
      }
    }
    const dir = mkdtempSync(join(tmpdir(), 'orca-lark-held-'))
    const statePath = join(dir, 'lark-state.json')
    let store = new LarkStateStore(statePath)
    await store.load()
    const startDrainer = () => {
      const clients = new Map([app, secondApp].map((id) => [id, clientOf(id)]))
      const turnUi = createLarkTurnUi({
        stateStore: store,
        getClient: (id) => clients.get(id) ?? null,
        replyInThreadDisabled: new Set(),
        now: Date.now,
        patchThrottleMs: 0
      })
      return new LarkReplyDrainer({
        stateStore: store,
        getClient: (id) => clients.get(id) ?? null,
        listConnectedAppIds: () => [app, secondApp],
        getBotNameForApp: () => 'Scout',
        replyJournal: () => journal,
        replyInThreadDisabled: new Set(),
        ...bindStatusCardDrainerCallbacks(turnUi, store),
        isBusy: (externalId) => externalId === busyChat
      })
    }
    let busyChat: string | undefined
    let drainer = startDrainer()
    try {
      // More than one page of group answers; the first one's card says Done before the limit refuses it.
      const group = Array.from({ length: 51 }, (_, i) => `a${String(i).padStart(2, '0')}`)
      for (const id of group) {
        store.upsertThread({
          appId: app,
          threadId: `omt_${id}`,
          rootMessageId: `om_${id}`,
          chatId: 'oc_group',
          botId: 'bot_scout'
        })
        owe(id, `Group answer ${id}`, `omt_${id}`)
      }
      store.upsertPendingStatusCard({
        appId: app,
        externalId: `${app}:omt_a00`,
        messageId: 'om_done_card',
        deliveryIds: ['a00'],
        createdAt: Date.now()
      })
      owe('b1', 'Nightly report', 'open_id:ou_owner')
      owe('b2', 'Late only because Orca was closed', 'oc_other', 72, secondApp)
      await drainer.drain()
      expect(rows.map((r) => r.deliveryId)).toEqual([...group, 'b1'])
      expect(posted).toEqual([expect.stringContaining('Late only because Orca was closed')])
      expect(patched).toEqual([expect.stringContaining('Done')])

      vi.setSystemTime(Date.now() + 72 * HOUR_MS)
      await drainer.drain()
      expect(rows.map((r) => r.deliveryId)).toEqual([...group, 'b1'])

      drainer.stop()
      await store.flush()
      store = new LarkStateStore(statePath)
      await store.load()
      drainer = startDrainer()
      overQuota = false
      // A chat whose card is being picked up again when the pause ends is passed over at first.
      busyChat = `${app}:omt_a01`
      await drainer.drain()
      expect(rows.map((r) => r.deliveryId)).toEqual(['a01'])
      busyChat = undefined
      await drainer.drain()
      await drainer.drain()
      expect(rows).toEqual([])
      expect(posted).toHaveLength(53)
      for (const prose of [...group.map((id) => `Group answer ${id}`), 'Nightly report']) {
        expect(posted.filter((body) => body.includes(prose))).toHaveLength(1)
      }
      // The Done card now has its answer, so it stays as it is.
      expect(patched).toHaveLength(1)
      expect(deleted).toEqual([])
    } finally {
      drainer.stop()
      await store.flush()
      rmSync(dir, { recursive: true, force: true })
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

  it('starts on a group message that arrives over quota and answers it in the same chat after the pause', async () => {
    const slot = Symbol.for('orca.host.secretStore')
    const previousStore = Object.getOwnPropertyDescriptor(globalThis, slot)
    const unused = () => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.useFakeTimers({ toFake: ['Date'] })
    const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
    try {
      const { server, service, fake, outbox, push } = await createTopicHarness(tracker, {
        scout: { sendErrors: [{ httpStatus: 429, code: 99991403, msg: 'monthly quota exceeded' }] },
        messagesById: {
          om_over: [{ message_id: 'om_over', sender: { id: 'ou_owner_ada', sender_type: 'user' } }]
        }
      })
      await expect(
        service.getRestClient(APP_SCOUT)?.sendMessage({
          receiveIdType: 'chat_id',
          receiveId: 'oc_other',
          msgType: 'text',
          content: '{"text":"hi"}'
        })
      ).rejects.toThrow()
      vi.setSystemTime(Date.now() + 10 * 60_000)
      await push(APP_SCOUT, {
        id: 'om_over',
        rootId: 'om_quoted',
        text: '@_user_1 summarize the launch'
      })
      await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
      expect(fake.turns[0]).toMatchObject({
        externalId: `${APP_SCOUT}:om_over`,
        deliveryId: 'om_over',
        prompt: expect.stringContaining('summarize the launch')
      })

      // Refused by the chat: nothing of it may show up in the group later.
      vi.spyOn(fake.seam, 'start').mockImplementationOnce(async (_host, conversation) => ({
        conversation,
        initial: refused('chat_gone')
      }))
      await push(APP_SCOUT, { id: 'om_refused', text: '@_user_1 and the logo?' })
      await vi.waitFor(() => expect(fake.seam.start).toHaveBeenCalledTimes(1))

      // The pause ends soon enough that Lark would still accept the cards' own requests.
      vi.setSystemTime(Date.now() + 50 * 60_000 + 1)
      await outbox.journal.enqueueFilled?.({
        account: larkReplyAccount(APP_SCOUT),
        deliveryId: 'om_over',
        conversation: { source: 'lark', externalId: `${APP_SCOUT}:om_over` },
        sessionId: 's_over',
        prose: 'Launch is on track.',
        filledAt: Date.now()
      })
      service.repliesFilled()
      await vi.waitFor(() => expect(outbox.rows).toEqual([]))
      await service.bridge.drainReplies()
      expect(server.ops).toEqual([
        expect.objectContaining({
          kind: 'reply',
          targetId: 'om_over',
          content: expect.stringContaining('Launch is on track.')
        })
      ])

      // People quoting the question in the main chat are not talking to the assistant.
      await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: 'ou_member_sam' }, sender_type: 'user' },
        message: {
          message_id: 'om_aside',
          root_id: 'om_over',
          parent_id: 'om_over',
          chat_id: 'oc_topic_grp',
          chat_type: 'group',
          message_type: 'text',
          content: JSON.stringify({ text: 'nice, thanks everyone' })
        }
      })

      await push(APP_SCOUT, {
        id: 'om_next',
        threadId: 'omt_minted',
        rootId: 'om_over',
        text: '@_user_1 and the budget?'
      })
      await vi.waitFor(() => expect(fake.turns).toHaveLength(2))
      expect(fake.turns[1]).toMatchObject({
        externalId: `${APP_SCOUT}:om_over`,
        deliveryId: 'om_next'
      })
    } finally {
      vi.useRealTimers()
      vi.restoreAllMocks()
      await cleanupTopicHarness(tracker)
      Object.defineProperty(
        globalThis,
        slot,
        previousStore ?? { value: undefined, writable: true, configurable: true }
      )
    }
  })
})
