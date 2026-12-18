import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { LarkBridge } from './lark-bridge'
import { LarkApiError } from './lark-http-transport'
import { larkReplyAccount } from './lark-message-text'
import { sendLarkFiles } from './lark-outbound-files'
import { LarkReplyDrainer } from './lark-reply-drainer'
import { LarkRestClient } from './lark-rest-client'
import { LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'
import { acquireStatusCardUpdate, deletePendingStatusCard } from './lark-status-card-patch'

const HOUR_MS = 60 * 60 * 1_000

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

describe('Feishu/Lark monthly API quota pause (99991403)', () => {
  it('pauses on 99991403 with 1h/2h/4h/6h backoff, blocks wakes and sends, logs once per pause, delivers saved replies after resume, and resets after success', async () => {
    vi.useFakeTimers()
    const startMs = Date.UTC(2026, 11, 18, 0, 0, 0)
    vi.setSystemTime(startMs)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    warnSpy.mockClear()
    const quotaApp = 'cli_quota_app_0001'
    const secret = 'sec_never_log_me'
    let serverMode: 'quota' | 'ok' = 'quota'
    const calls: string[] = []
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

    const makeRow = (id: string, chatId: string, prose: string): JournalConnectorReplyRow => ({
      account: larkReplyAccount(quotaApp),
      deliveryId: id,
      conversation: { source: 'lark', externalId: `${quotaApp}:${chatId}` },
      sessionId: `s_${id}`,
      epoch: 'e1',
      messageId: id,
      queued: false,
      fill: { outcome: 'answered', prose, answerDeliveryId: id, filledAt: startMs }
    })

    const owed = [
      makeRow('d_q1', 'oc_qchat_1', 'First saved reply'),
      makeRow('d_q2', 'oc_qchat_2', 'Second saved reply')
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
      getClient: () => client,
      listConnectedAppIds: () => [quotaApp],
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

    try {
      // 1. First 99991403 on status-card PATCH: 0 retries, no delete/send fallback, drain stops.
      await drainer.drain(quotaApp)
      expect(calls).toEqual([`PATCH /open-apis/im/v1/messages/${statusCardId}`])
      expect(sleeps).toEqual([])
      expect(sent.size).toBe(0)
      expect(sweepSpy).not.toHaveBeenCalled()
      expect(store.hasPendingStatusCard(quotaApp, statusCardId)).toBe(true)
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy.mock.calls[0]?.[1]).toEqual({
        appId: quotaApp,
        code: 99991403,
        resumeAt: new Date(startMs + 1 * HOUR_MS).toISOString()
      })
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(secret)

      // 2. Wakes, new saved replies, and direct turn-end calls are blocked until the 1h pause ends.
      owed.push(makeRow('d_q3', 'oc_qchat_3', 'Queued during pause'))
      await drainer.drain(quotaApp)
      await drainer.drain()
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
      expect(warnSpy).toHaveBeenCalledTimes(1)

      // 3. Backoff ladder grows 1h -> 2h -> 4h -> 6h -> 6h (one probe & one log per pause).
      const expectedNextWaitsHours = [2, 4, 6, 6]
      let elapsedMs = 1 * HOUR_MS - 1
      for (const [idx, nextHours] of expectedNextWaitsHours.entries()) {
        const expectedCallsBefore = idx + 1
        await vi.advanceTimersByTimeAsync(1)
        elapsedMs += 1
        expect(calls).toHaveLength(expectedCallsBefore + 1)
        expect(warnSpy).toHaveBeenCalledTimes(expectedCallsBefore + 1)
        expect(warnSpy.mock.calls.at(-1)?.[1]).toEqual({
          appId: quotaApp,
          code: 99991403,
          resumeAt: new Date(startMs + elapsedMs + nextHours * HOUR_MS).toISOString()
        })

        // Stay silent through the entire new pause window even when woken.
        await drainer.drain(quotaApp)
        await vi.advanceTimersByTimeAsync(nextHours * HOUR_MS - 1)
        elapsedMs += nextHours * HOUR_MS - 1
        expect(calls).toHaveLength(expectedCallsBefore + 1)
      }

      // 4. Quota recovers: crossing the 6h boundary delivers all saved replies (including queued).
      serverMode = 'ok'
      await vi.advanceTimersByTimeAsync(1)
      expect(sent).toEqual(new Set(['d_q1', 'd_q2', 'd_q3']))
      expect(sweepSpy).toHaveBeenCalledTimes(1)

      // 5. Successful send reset the backoff: next 99991403 pauses for 1h (not 6h).
      serverMode = 'quota'
      const resetStartMs = Date.now()
      const callsBeforeReset = calls.length
      const warnsBeforeReset = warnSpy.mock.calls.length
      owed.push(makeRow('d_q4', 'oc_qchat_4', 'After reset'))
      await drainer.drain(quotaApp)
      expect(calls).toHaveLength(callsBeforeReset + 1)
      expect(warnSpy).toHaveBeenCalledTimes(warnsBeforeReset + 1)
      expect(warnSpy.mock.calls.at(-1)?.[1]).toEqual({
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

  it('keeps other 429 rate limits (99991400) on short retry backoff without entering the 1h quota pause', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    warnSpy.mockClear()
    const appId = 'cli_rl_app_0001'
    let attempts = 0
    const sleeps: number[] = []

    const client = new LarkRestClient({
      appId,
      appSecret: 'sec_rl_test',
      region: 'feishu',
      fetchImpl: async (input) => {
        const url = new URL(String(input))
        if (url.pathname.includes('/tenant_access_token/')) {
          return jsonResp({ code: 0, tenant_access_token: 'tok_rl', expire: 7200 })
        }
        attempts += 1
        // Fail all 4 attempts in first drain (1 + 3 retries), then succeed on short drainer retry.
        if (attempts <= 4) {
          return jsonResp({ code: 99991400, msg: 'too many requests' }, 429)
        }
        return jsonResp({ code: 0, data: { message_id: 'om_rl_ok' } })
      },
      sleep: async (ms) => {
        sleeps.push(ms)
      }
    })

    const owed: JournalConnectorReplyRow[] = [
      {
        account: larkReplyAccount(appId),
        deliveryId: 'd_rl1',
        conversation: { source: 'lark', externalId: `${appId}:oc_rl_chat` },
        sessionId: 's_rl',
        epoch: 'e1',
        messageId: 'd_rl1',
        queued: false,
        fill: {
          outcome: 'answered',
          prose: 'Rate-limited reply',
          answerDeliveryId: 'd_rl1',
          filledAt: 1
        }
      }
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
    const drainer = new LarkReplyDrainer({
      stateStore: store,
      getClient: () => client,
      listConnectedAppIds: () => [appId],
      getBotNameForApp: () => 'Scout',
      replyJournal: () => journal,
      replyInThreadDisabled: new Set(),
      recallStatusCard: async () => {},
      retryBaseMs: 500
    })

    try {
      await drainer.drain(appId)
      expect(attempts).toBe(4)
      expect(sleeps).toEqual([1_000, 2_000, 4_000])
      expect(drainer.isQuotaPaused(appId)).toBe(false)
      expect(sent.size).toBe(0)

      await vi.advanceTimersByTimeAsync(500)
      expect(attempts).toBe(5)
      expect(sent.has('d_rl1')).toBe(true)
    } finally {
      warnSpy.mockRestore()
      drainer.stop()
      store.close()
      vi.useRealTimers()
    }
  })

  it('blocks status-card PATCHes and file uploads during a quota pause without doubling image uploads or forgetting Thinking cards', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    warnSpy.mockClear()
    const dir = mkdtempSync(join(tmpdir(), 'lark-quota-files-'))
    const imgPath = join(dir, 'shot.png')
    const docPath = join(dir, 'notes.txt')
    writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    writeFileSync(docPath, 'hello')

    const appId = 'cli_quota_bridge_01'
    const externalId = `${appId}:oc_dm_quota`
    const quotaError = () =>
      new LarkApiError({
        httpStatus: 429,
        code: 99991403,
        apiMessage: 'monthly quota exceeded',
        path: '/open-apis/im/v1/messages'
      })

    const store = new LarkStateStore(':memory:')
    const client = new LarkRestClient({ appId, appSecret: 'sec_test', region: 'feishu' })
    const patchSpy = vi.spyOn(client, 'patchCardMessage').mockRejectedValue(quotaError())
    const deleteSpy = vi.spyOn(client, 'deleteMessage').mockRejectedValue(quotaError())
    const uploadImgSpy = vi.spyOn(client, 'uploadImage').mockRejectedValue(quotaError())
    const uploadFileSpy = vi.spyOn(client, 'uploadFile').mockRejectedValue(quotaError())
    const sendMsgSpy = vi.spyOn(client, 'sendMessage').mockRejectedValue(quotaError())

    const router = new LarkRouter({
      stateStore: store,
      getApp: () => null,
      getBot: () => null,
      onAuthorizedMessage: async () => {},
      sendNotice: async () => true,
      sendNote: async () => {},
      onOwnerPaired: async () => {},
      onPromptAnswer: async () => false,
      onStopRequested: async () => false
    })
    let seamHandler: ConversationWatchListener | undefined
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; LarkBridge only calls watch, start, send, linkedChat and receipts
    const seam = {
      watch: (_host: unknown, cb: ConversationWatchListener) => {
        seamHandler = cb
        return () => {}
      },
      start: async () => ({ initial: { outcome: 'accepted', inTurn: false } }),
      send: async () => ({ outcome: 'accepted', inTurn: false }),
      linkedChat: () => null,
      receipts: { known: () => false }
    } as unknown as ExternalConversationSeam
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test never reads the host
    const emptyHost = () => ({}) as never
    const bridge = new LarkBridge({
      seam: () => null,
      host: emptyHost,
      stateStore: store,
      getClient: (id) => (id === appId ? client : null),
      listConnectedAppIds: () => [appId],
      getBotNameForApp: () => 'Scout',
      getRouter: () => router
    })

    try {
      // 1. deletePendingStatusCard keeps the Thinking card on 99991403 (transient).
      store.upsertPendingStatusCard({
        appId,
        externalId,
        messageId: 'om_thinking_1',
        deliveryIds: ['d_t1'],
        createdAt: Date.now()
      })
      await deletePendingStatusCard(client, store, appId, 'om_thinking_1')
      expect(deleteSpy).toHaveBeenCalledTimes(1)
      expect(store.hasPendingStatusCard(appId, 'om_thinking_1')).toBe(true)

      // 2. Direct sendLarkFiles hitting 99991403 on an image returns unreachable with 1 upload (no file fallback).
      const directRes = await sendLarkFiles({
        stateStore: store,
        getClient: () => client,
        getBotNameForApp: () => 'Scout',
        replyInThreadDisabled: new Set(),
        drainReplies: async () => {},
        externalId,
        replyId: 'r_img_1',
        files: [
          { path: imgPath, name: 'shot.png', isImage: true, imageMimeType: 'image/png' },
          { path: docPath, name: 'notes.txt', isImage: false }
        ]
      })
      expect(directRes).toEqual({ sent: 0, failed: 'unreachable' })
      expect(uploadImgSpy).toHaveBeenCalledTimes(1)
      expect(uploadFileSpy).not.toHaveBeenCalled()
      expect(sendMsgSpy).not.toHaveBeenCalled()

      // 3. Bridge sendFiles hits 99991403 -> pauses app; second sendFiles makes zero HTTP calls.
      const firstBridgeFiles = await bridge.sendFiles(externalId, 'r_img_2', [
        { path: imgPath, name: 'shot.png', isImage: true, imageMimeType: 'image/png' }
      ])
      expect(firstBridgeFiles).toEqual({ sent: 0, failed: 'unreachable' })
      expect(uploadImgSpy).toHaveBeenCalledTimes(2)

      const pausedBridgeFiles = await bridge.sendFiles(externalId, 'r_img_3', [
        { path: imgPath, name: 'shot.png', isImage: true, imageMimeType: 'image/png' }
      ])
      expect(pausedBridgeFiles).toEqual({ sent: 0, failed: 'unreachable' })
      expect(uploadImgSpy).toHaveBeenCalledTimes(2)

      // 4. Live status-card PATCH hitting 99991403 through LarkBridge pauses the app so
      // subsequent activity PATCHes and file uploads make zero HTTP calls during the pause.
      const bridgeWithSeam = new LarkBridge({
        seam: () => seam,
        host: emptyHost,
        stateStore: store,
        getClient: (id) => (id === appId ? client : null),
        listConnectedAppIds: () => [appId],
        getBotNameForApp: () => 'Scout',
        getRouter: () => router,
        patchThrottleMs: 100
      })
      sendMsgSpy.mockResolvedValueOnce({ messageId: 'om_live_card' })
      vi.spyOn(client, 'addReaction').mockResolvedValueOnce({ reactionId: 'rx_1' })
      await bridgeWithSeam.dispatchInbound({
        app: {
          appId,
          appSecret: 'sec_test',
          region: 'feishu',
          botId: 'bot_1',
          installationId: 'inst_1',
          botOpenId: 'ou_bot',
          updatedAt: new Date(Date.now()).toISOString()
        },
        bot: makeTestBot({ id: 'bot_1', name: 'Scout', agent: 'claude' }),
        event: {
          appId,
          messageId: 'om_in_1',
          chatId: 'oc_dm_quota',
          chatType: 'p2p',
          msgType: 'text',
          content: JSON.stringify({ text: 'hi' }),
          senderOpenId: 'ou_user_1',
          senderType: 'user',
          mentions: []
        },
        text: 'hi',
        role: 'owner',
        isGroup: false,
        mentionedBot: false,
        teammateContext: []
      })
      await vi.advanceTimersByTimeAsync(200)
      const patchesBefore = patchSpy.mock.calls.length
      const uploadsBefore = uploadImgSpy.mock.calls.length
      // First activity PATCH hits 99991403 -> pauses the app.
      seamHandler?.({
        kind: 'activity',
        conversation: { source: 'lark', externalId },
        worktreeId: 'ws-1',
        paneKey: 'pane:1',
        text: 'Step 1',
        turnId: 1
      })
      await vi.waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(patchesBefore + 1))

      // Subsequent activity PATCHes and file uploads during the pause make zero HTTP calls.
      await vi.advanceTimersByTimeAsync(200)
      seamHandler?.({
        kind: 'activity',
        conversation: { source: 'lark', externalId },
        worktreeId: 'ws-1',
        paneKey: 'pane:1',
        text: 'Step 2',
        turnId: 1
      })
      await vi.advanceTimersByTimeAsync(500)
      seamHandler?.({
        kind: 'activity',
        conversation: { source: 'lark', externalId },
        worktreeId: 'ws-1',
        paneKey: 'pane:1',
        text: 'Step 3',
        turnId: 1
      })
      await vi.advanceTimersByTimeAsync(500)
      expect(patchSpy).toHaveBeenCalledTimes(patchesBefore + 1)
      expect(
        await bridgeWithSeam.sendFiles(externalId, 'r_after_patch_pause', [
          { path: imgPath, name: 'shot.png', isImage: true, imageMimeType: 'image/png' }
        ])
      ).toEqual({ sent: 0, failed: 'unreachable' })
      expect(uploadImgSpy).toHaveBeenCalledTimes(uploadsBefore)
      bridgeWithSeam.stopWatching()
    } finally {
      warnSpy.mockRestore()
      bridge.stopWatching()
      store.close()
      rmSync(dir, { recursive: true, force: true })
      vi.useRealTimers()
    }
  })
})
