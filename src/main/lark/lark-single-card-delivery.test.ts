import { expect, it, vi } from 'vitest'
import { LarkApiError } from './lark-http-transport'
import { APP, setup, answeredRow } from './lark-bridge-status-card.test-fixture'
it.each(['answered', 'handoff', 'rejected', 'failed', 'cancelled'] as const)(
  'keeps one message throughout %s, including repeated drains',
  async (outcome) => {
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'bot-1')
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', APP)
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'oc_group')
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
    const test = setup({ outcome: 'accepted' }, outcome === 'handoff')
    const { bridge, routed, store, owed, raw, close, emitActivity, advanceNow } = test
    try {
      store.upsertThread({
        appId: APP,
        threadId: 'oc_dm',
        rootMessageId: 'om_root',
        chatId: 'oc_group',
        botId: 'bot-1',
        now: 1
      })
      const msg = routed('om_msg_0001')
      Object.assign(msg, {
        isGroup: true,
        mentionedBot: true,
        existingThreadId: 'oc_dm',
        existingRootMessageId: 'om_root'
      })
      Object.assign(msg.event, { chatType: 'group', chatId: 'oc_group' })
      await bridge.dispatchInbound(msg)
      advanceNow(4000)
      emitActivity('Reading secret', [{ title: 'secret', status: 'in_progress' }])
      await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalled())
      if (outcome === 'answered') {
        for (const listener of test.listeners) {
          listener({
            kind: 'prompt',
            conversation: { source: 'lark', externalId: test.externalId },
            worktreeId: 'ws',
            paneKey: 'pane',
            answered: true,
            prompt: {
              kind: 'approval',
              promptId: 'approval',
              tool: 'Bash',
              options: [],
              raisedBy: 'conversation'
            }
          })
        }
        await vi.waitFor(() =>
          expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain('Resuming')
        )
        advanceNow(4000)
        emitActivity('Reading secret', [{ title: 'secret', status: 'in_progress' }])
        await vi.waitFor(() =>
          expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain('Reading')
        )
      }
      if (outcome === 'rejected') {
        raw.patchCardMessage.mockRejectedValueOnce(
          new LarkApiError({
            httpStatus: 400,
            code: 230001,
            apiMessage: 'invalid',
            path: '/open-apis/im/v1/messages/om_reply_1'
          })
        )
      }
      const answer = answeredRow(1, 'oc_dm')
      if (outcome !== 'rejected' && outcome !== 'handoff') {
        answer.fill!.outcome = outcome
      }
      owed.push(answer)
      await bridge.drainReplies(APP)
      if (outcome === 'rejected') {
        expect(test.sent.size).toBe(0)
        expect(store.getPendingStatusCard(APP, 'om_reply_1')?.patchConfirmed).toBe(false)
      }
      await bridge.drainReplies(APP)
      expect(test.sent.has(answer.deliveryId)).toBe(true)
      if (outcome === 'handoff') {
        await vi.waitFor(() =>
          expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain('Completed')
        )
        expect(JSON.stringify(raw.patchCardMessage.mock.calls)).toContain('Waiting')
      }
      expect(raw.uploadImage).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(raw.replyMessage.mock.calls)).toContain('img_test_loading')
      expect(raw.replyMessage.mock.calls[0][0]).toMatchObject({ uuid: 'om_msg_0001' })
      expect(raw.replyMessage).toHaveBeenCalledTimes(1)
      expect(raw.sendMessage).not.toHaveBeenCalled()
      expect(raw.patchCardMessage.mock.calls.every(([id]) => id === 'om_reply_1')).toBe(true)
      const patches = JSON.stringify(raw.patchCardMessage.mock.calls)
      expect(patches.match(/<at id=ou_owner>/g) ?? []).toHaveLength(
        answer.fill!.outcome === 'answered' ? 1 : 0
      )
      expect(raw.deleteMessage).not.toHaveBeenCalled()
      if (answer.fill!.outcome === 'answered' && outcome !== 'handoff') {
        expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain('answer 1')
      }
      expect(JSON.stringify(raw.patchCardMessage.mock.calls)).not.toContain('secret')
    } finally {
      close()
      vi.unstubAllEnvs()
    }
  }
)

it.each(['shared', 'missing', 'legacy', 'other', 'disabled', 'oversize', 'restart'] as const)(
  'handles %s group delivery without crossing request modes',
  async (mode) => {
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'bot-1')
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', APP)
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'oc_group')
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', mode === 'disabled' ? '0' : '1')
    const { bridge, store, raw, owed, sent, externalId, close, listeners } = setup({
      outcome: 'accepted'
    })
    try {
      store.upsertThread({
        appId: APP,
        threadId: 'oc_dm',
        rootMessageId: 'om_root',
        chatId: 'oc_group',
        botId: mode === 'other' ? 'bot-2' : 'bot-1',
        now: 1
      })
      const first = answeredRow(1, 'oc_dm')
      const second = answeredRow(2, 'oc_dm')
      if (mode !== 'missing') {
        store.upsertPendingStatusCard({
          appId: APP,
          externalId,
          messageId: 'original',
          deliveryIds:
            mode === 'shared' ? [first.deliveryId, second.deliveryId] : [first.deliveryId],
          createdAt: 1,
          singleCard: mode !== 'legacy' && mode !== 'other',
          singleCardAsker: 'ou_owner'
        })
      }
      if (mode === 'restart') {
        bridge.startWatching()
        for (const listener of listeners) {
          listener({
            kind: 'prompt',
            conversation: { source: 'lark', externalId },
            worktreeId: 'ws',
            paneKey: 'pane',
            prompt: {
              kind: 'approval',
              promptId: 'approval',
              tool: 'Bash',
              options: [],
              raisedBy: 'conversation'
            }
          })
        }
        await vi.waitFor(() =>
          expect(JSON.stringify(raw.patchCardMessage.mock.calls)).toContain(
            'Waiting for confirmation in Orca'
          )
        )
        expect(raw.replyMessage).not.toHaveBeenCalled()
        return
      }
      if (mode === 'disabled') {
        store.upsertPendingStatusCard({
          appId: APP,
          externalId,
          messageId: 'handoff',
          deliveryIds: [second.deliveryId],
          createdAt: 1,
          singleCard: true,
          singleCardRoot: 'root',
          patchConfirmed: true,
          patchedAnswerDeliveryId: second.deliveryId
        })
        await bridge.drainReplies(APP)
        expect(store.getPendingStatusCard(APP, 'handoff')?.singleCardRoot).toBe('root')
        expect(store.hasPendingStatusCard(APP, 'original')).toBe(true)
        expect(raw.deleteMessage).not.toHaveBeenCalled()
        vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
      }
      first.fill!.prose = `${'文'.repeat(mode === 'oversize' ? 10000 : 2000)} tail`
      owed.push(first)
      await bridge.drainReplies(APP)
      expect(sent.has(first.deliveryId)).toBe(mode !== 'missing')
      if (mode === 'other' || mode === 'legacy') {
        expect(raw.replyMessage).toHaveBeenCalledTimes(1)
        return
      }
      expect(raw.replyMessage).not.toHaveBeenCalled()
      expect(raw.sendMessage).not.toHaveBeenCalled()
      expect(raw.deleteMessage).not.toHaveBeenCalled()
      if (mode === 'missing') {
        expect(raw.patchCardMessage).not.toHaveBeenCalled()
        return
      }
      expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain(
        mode === 'oversize' ? 'Preview only' : ' tail'
      )
      if (mode === 'shared') {
        owed.push(second)
        await bridge.drainReplies(APP)
        expect(sent.has(second.deliveryId)).toBe(true)
        expect(raw.patchCardMessage.mock.calls.map(([id]) => id)).toEqual(['original', 'original'])
        const last = JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))
        expect(last).toContain(' tail')
        expect(last).toContain('answer 2')
      }
    } finally {
      close()
      vi.unstubAllEnvs()
    }
  }
)
