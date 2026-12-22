import { lookupLarkSentReply } from './lark-topic-history'
import { expect, it, vi } from 'vitest'
import { LarkApiError } from './lark-http-transport'
import { APP, setup, answeredRow } from './lark-bridge-status-card.test-fixture'
const singleCardDeliveryOutcomes = [
  'answered',
  'button',
  'next prompt',
  'handoff',
  'rejected',
  'failed',
  'cancelled',
  'capacity',
  'disconnect',
  'stop',
  'clear'
] as const
it.each(singleCardDeliveryOutcomes)(
  'keeps one message throughout %s, including repeated drains',
  async (scenario) => {
    const outcome = scenario === 'button' || scenario === 'next prompt' ? 'answered' : scenario
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'bot-1')
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', APP)
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'oc_group')
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
    const test = setup({ outcome: 'accepted' }, ['handoff', 'stop', 'clear'].includes(outcome))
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
      if (outcome === 'capacity') {
        for (let i = 0; i < 500; i++) {
          store.upsertPendingStatusCard({
            appId: APP,
            externalId: test.externalId,
            messageId: `held${i}`,
            deliveryIds: [`id${i}`],
            createdAt: i,
            singleCard: true,
            singleCardRoot: `root${i}`,
            patchConfirmed: true
          })
        }
        await expect(bridge.dispatchInbound(msg)).rejects.toThrow('Too many')
        expect(store.listPendingStatusCards(APP)).toHaveLength(500)
        return
      }
      if (outcome === 'disconnect') {
        test.getClient.mockReturnValueOnce(test.getClient()).mockReturnValueOnce(null)
        await expect(bridge.dispatchInbound(msg)).rejects.toThrow('disconnected')
        expect(raw.replyMessage).not.toHaveBeenCalled()
        return
      }
      await bridge.dispatchInbound(msg)
      advanceNow(4000)
      emitActivity('Reading secret', [{ title: 'secret', status: 'in_progress' }])
      await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalled())
      if (outcome === 'answered') {
        raw.patchCardMessage.mockImplementationOnce(async () => {
          advanceNow(4000)
          emitActivity('Reading secret', [])
          for (const listener of test.listeners) {
            listener({
              kind: 'prompt',
              conversation: { source: 'lark', externalId: test.externalId },
              worktreeId: 'ws',
              paneKey: 'pane',
              answered: true,
              prompt: {
                kind: 'approval',
                promptId: 'previous',
                tool: 'Bash',
                options: [],
                raisedBy: 'conversation'
              }
            })
          }
        })
        for (const listener of test.listeners) {
          listener({
            kind: 'prompt',
            conversation: { source: 'lark', externalId: test.externalId },
            worktreeId: 'ws',
            paneKey: 'pane',
            prompt: {
              kind: 'approval',
              promptId: 'approval',
              tool: 'Bash',
              options: [{ id: 'allow', label: 'Allow' }],
              raisedBy: 'conversation'
            }
          })
        }
        await vi.waitFor(() =>
          expect(test.promptCards.find(`${APP}:om_reply_1`)?.singleCard).toBe(true)
        )
        expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain('optionId')
        const prompt = test.promptCards.find(`${APP}:om_reply_1`)!
        if (scenario === 'button') {
          expect(await bridge.answerPrompt(prompt, 'allow', 'ou_first')).toBe(true)
          expect(test.promptCards.hasPending(test.externalId)).toBe(false)
        } else {
          if (scenario === 'next prompt') {
            const handle = test.promptCards.handle.bind(test.promptCards)
            vi.spyOn(test.promptCards, 'handle').mockImplementationOnce(async (event, ops) => {
              await handle(event, ops)
              if (event.kind === 'prompt') {
                await handle(
                  { ...event, answered: undefined, prompt: { ...event.prompt, promptId: 'next' } },
                  { ...ops, post: async () => ({ ...prompt, promptId: 'next' }) }
                )
              }
              return true
            })
          }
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
        }
        if (scenario === 'next prompt') {
          await vi.waitFor(() =>
            expect(test.promptCards.find(`${APP}:om_reply_1`)?.promptId).toBe('next')
          )
          expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain('optionId')
          return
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
      if (outcome === 'stop' || outcome === 'clear') {
        raw.patchCardMessage.mockImplementationOnce(async () => {
          if (outcome === 'stop') {
            bridge.stopWatching()
          } else {
            bridge.clearApp(APP)
          }
        })
        owed.push(answer)
        await bridge.drainReplies(APP)
        expect(JSON.stringify(raw.patchCardMessage.mock.calls)).not.toContain('Waiting')
        return
      }
      if (outcome === 'handoff') {
        raw.patchCardMessage.mockImplementationOnce(async () => {
          for (let i = 0; i < 501; i++) {
            store.upsertPendingStatusCard({
              appId: APP,
              externalId: 'other',
              messageId: `normal${i}`,
              deliveryIds: [`id${i}`],
              createdAt: i + 1000000
            })
          }
        })
      }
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
        expect(JSON.stringify(raw.patchCardMessage.mock.calls)).toContain('answer 1')
        expect(JSON.stringify(raw.patchCardMessage.mock.calls)).not.toContain('Handed off')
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
      if (outcome === 'handoff') {
        expect(raw.deleteMessage).not.toHaveBeenCalledWith('om_reply_1')
      } else {
        expect(raw.deleteMessage).not.toHaveBeenCalled()
      }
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

const singleCardGroupDeliveryModes = [
  'shared',
  'missing',
  'stuck',
  'legacy',
  'other',
  'disabled',
  'oversize',
  'restart'
] as const
it.each(singleCardGroupDeliveryModes)(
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
      if (mode === 'stuck') {
        store.upsertPendingStatusCard({
          appId: APP,
          externalId,
          messageId: 'stuck',
          createdAt: 1,
          deliveryIds: ['other'],
          singleCard: true,
          pendingFinal: 'offline'
        })
        raw.patchCardMessage.mockRejectedValueOnce(new Error('offline'))
      }
      if (mode !== 'missing' && mode !== 'stuck') {
        store.upsertPendingStatusCard({
          appId: APP,
          externalId,
          messageId: 'original',
          deliveryIds:
            mode === 'shared' ? [first.deliveryId, second.deliveryId] : [first.deliveryId],
          createdAt: 1,
          singleCardTurnId: mode === 'restart' ? 101 : undefined,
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
        expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain('"turnId":"101"')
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
      expect(sent.has(first.deliveryId)).toBe(true)
      if (mode === 'other' || mode === 'legacy' || mode === 'missing' || mode === 'stuck') {
        expect(raw.replyMessage).toHaveBeenCalledTimes(1)
        return
      }
      expect(raw.replyMessage).not.toHaveBeenCalled()
      expect(raw.sendMessage).not.toHaveBeenCalled()
      expect(raw.deleteMessage).not.toHaveBeenCalled()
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

const singleCardLiveUpdateAndRecoveryModes = [
  'retry',
  'quiet',
  'direct',
  'both',
  'partial failure',
  'partial retry',
  'partial flush',
  'partial double',
  'partial cancelled',
  'unpersisted',
  'files',
  'report',
  'late end'
]
it.each(singleCardLiveUpdateAndRecoveryModes)(
  'keeps the original live card for %s',
  async (mode) => {
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'bot-1')
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', APP)
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'oc_group')
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
    const { bridge, routed, store, owed, sent, raw, endTurn, close, startTurn, externalId } = setup(
      { outcome: 'accepted' },
      false,
      mode === 'direct' || mode === 'both' || mode.startsWith('partial')
    )
    try {
      store.upsertThread({
        appId: APP,
        threadId: 'oc_dm',
        rootMessageId: 'om_root',
        chatId: 'oc_group',
        botId: 'bot-1',
        now: 1
      })
      const [a, b, c] = [1, 2, 3].map((i) => answeredRow(i, 'oc_dm'))
      for (const row of [a, b, c]) {
        const msg = routed(row.deliveryId)
        Object.assign(msg, {
          isGroup: true,
          mentionedBot: true,
          existingThreadId: 'oc_dm',
          existingRootMessageId: 'om_root'
        })
        Object.assign(msg.event, { chatType: 'group', chatId: 'oc_group' })
        await bridge.dispatchInbound(msg)
        if (row === a) {
          startTurn(101, a.deliveryId)
          if (mode === 'report') {
            const report = answeredRow(9, 'oc_dm', 'report:test')
            report.deliveryId = 'report:test'
            report.fill!.turnStartedAt = 101
            owed.push(report)
            await bridge.drainReplies(APP)
            expect(sent.has(report.deliveryId)).toBe(true)
            expect(raw.replyMessage).toHaveBeenCalledTimes(1)
            owed.push(a)
            await bridge.drainReplies(APP)
            const result = JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))
            expect(result).toContain('answer 9')
            expect(result).toContain('answer 1')
            const late = answeredRow(8, 'oc_dm', 'report:late')
            late.deliveryId = 'report:late'
            late.fill!.turnStartedAt = 101
            owed.push(late)
            await bridge.drainReplies(APP)
            const updated = JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))
            expect(updated).toContain('answer 8')
            expect(updated).toContain('answer 1')
            return
          }
          if (mode === 'late end') {
            endTurn({ turnId: 99, answerDeliveryId: 'old' })
            await new Promise((resolve) => setImmediate(resolve))
            await bridge.dispatchInbound({
              ...msg,
              event: { ...msg.event, messageId: b.deliveryId }
            })
            expect(raw.replyMessage).toHaveBeenCalledTimes(1)
            expect(raw.patchCardMessage).not.toHaveBeenCalled()
            expect(store.hasPendingStatusCard(APP, 'om_reply_1')).toBe(true)
            return
          }
          if (mode === 'files') {
            expect(bridge.blocksFiles(externalId, 102)).toBe(false)
            owed.push(a)
            await bridge.drainReplies(APP)
            expect(await bridge.sendFiles(externalId, 'file', [])).toEqual({
              sent: 0,
              failed: 'rejected'
            })
            return
          }
          continue
        }
        if (row === b) {
          if (mode === 'both' || mode.startsWith('partial')) {
            if (mode === 'partial flush') {
              raw.patchCardMessage.mockImplementationOnce(async () => {
                vi.spyOn(store, 'flush').mockRejectedValueOnce(new Error('disk'))
              })
            } else if (mode.startsWith('partial')) {
              raw.patchCardMessage.mockRejectedValueOnce(new Error('offline'))
            }
            if (mode === 'partial double' || mode === 'partial cancelled') {
              raw.patchCardMessage.mockRejectedValueOnce(new Error('offline'))
            }
            for (const r of [a, b]) {
              if (r === b && (mode === 'partial retry' || mode === 'partial flush')) {
                await vi.waitFor(() =>
                  expect(
                    store.getPendingStatusCard(APP, 'om_reply_1')?.singleCardReplies?.[0]?.pending
                  ).toBe(true)
                )
                await bridge.drainReplies(APP)
                expect(lookupLarkSentReply('om_reply_1')).toContain(a.deliveryId)
                expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain(
                  a.deliveryId
                )
              }
              endTurn({
                stateOnly: false,
                origin: 'delivery',
                at: 123,
                turnId: 101,
                answerDeliveryId: r.deliveryId,
                lastAssistantMessage: r.deliveryId
              })
            }
            await vi.waitFor(() =>
              expect(raw.patchCardMessage).toHaveBeenCalledTimes(
                mode === 'partial retry' || mode === 'partial flush' ? 3 : 2
              )
            )
            if (mode === 'partial double' || mode === 'partial cancelled') {
              expect(store.getPendingStatusCard(APP, 'om_reply_1')?.pendingFinal).toContain(
                b.deliveryId
              )
              if (mode === 'partial cancelled') {
                const pending = store.getPendingStatusCard(APP, 'om_reply_1')!
                store.upsertPendingStatusCard({
                  ...pending,
                  pendingFinalAnswered: false,
                  pendingFinal: 'Stopped'
                })
              }
              await bridge.drainReplies(APP)
              expect(raw.patchCardMessage).toHaveBeenCalledTimes(3)
              expect(lookupLarkSentReply('om_reply_1')).toContain(
                mode === 'partial cancelled' ? 'Stopped' : b.deliveryId
              )
            }
            const last = JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))
            expect(last).toContain(a.deliveryId)
            expect(last).toContain(mode === 'partial cancelled' ? 'Stopped' : b.deliveryId)
            expect(store.hasPendingStatusCard(APP, 'om_reply_1')).toBe(false)
            break
          }
          if (mode === 'direct' || mode === 'unpersisted') {
            endTurn({
              stateOnly: false,
              origin: 'delivery',
              at: 123,
              turnId: 101,
              answerDeliveryId: a.deliveryId,
              lastAssistantMessage: 'partial direct'
            })
            await vi.waitFor(() =>
              expect(JSON.stringify(raw.patchCardMessage.mock.calls)).toContain('partial direct')
            )
            expect(store.getPendingStatusCard(APP, 'om_reply_1')?.singleCardReplies).toHaveLength(1)
            break
          }
          if (mode === 'retry') {
            raw.patchCardMessage.mockRejectedValueOnce(new Error('offline'))
          }
          owed.push(a)
          await bridge.drainReplies(APP)
          if (mode === 'quiet') {
            b.fill!.outcome = 'quiet'
            owed.push(b)
            await bridge.drainReplies(APP)
            const last = JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))
            expect(last).not.toContain('without a public result')
            expect(last).not.toContain('暂时未能生成回复')
            expect(last).toContain('answer 1')
            break
          }
          expect(sent.has(a.deliveryId)).toBe(false)
        } else {
          await bridge.drainReplies(APP)
          expect(sent.has(a.deliveryId)).toBe(true)
          expect(store.getPendingStatusCard(APP, 'om_reply_1')?.singleCardReplies).toHaveLength(1)
        }
      }
      expect(raw.replyMessage).toHaveBeenCalledTimes(1)
      expect(raw.sendMessage).not.toHaveBeenCalled()
      expect(raw.deleteMessage).not.toHaveBeenCalled()
    } finally {
      close()
      vi.unstubAllEnvs()
    }
  }
)
