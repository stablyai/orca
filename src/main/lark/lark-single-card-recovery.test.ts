import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { APP, setup, answeredRow } from './lark-bridge-status-card.test-fixture'

beforeEach(() => {
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', APP)
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'bot-1')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'group')
})
afterEach(() => vi.unstubAllEnvs())

it('shows a failed first card with the original request uuid', async () => {
  const { raw, bridge, routed, close } = setup({ outcome: 'accepted' })
  try {
    const msg = routed('in')
    Object.assign(msg, { isGroup: true, mentionedBot: true })
    Object.assign(msg.event, { chatType: 'group', chatId: 'group' })
    raw.replyMessage.mockRejectedValueOnce(new Error('refused'))
    await expect(bridge.dispatchInbound(msg)).rejects.toThrow('refused')
    expect(raw.replyMessage.mock.calls[1]?.[0]).toMatchObject({ uuid: 'in' })
    expect(JSON.stringify(raw.replyMessage.mock.calls[1])).toContain("Couldn't start")
  } finally {
    close()
  }
})

it.each(['partial', 'quiet', 'disabled', 'other app', 'race', 'retry'] as const)(
  'recovers a single card through %s',
  async (mode) => {
    const { raw, bridge, store, owed, sent, externalId, close } = setup(
      { outcome: 'accepted' },
      mode === 'partial' || mode === 'retry' || mode === 'race'
    )
    try {
      const a = answeredRow(1, 'oc_dm'),
        b = answeredRow(2, 'oc_dm')
      store.upsertThread({
        appId: APP,
        threadId: 'oc_dm',
        rootMessageId: 'root',
        chatId: 'group',
        botId: 'bot-1',
        now: 1
      })
      store.upsertPendingStatusCard({
        appId: APP,
        externalId,
        messageId: 'original',
        createdAt: 1,
        singleCard: true,
        singleCardTurnId: 1,
        deliveryIds: mode === 'partial' ? [a.deliveryId, b.deliveryId] : [a.deliveryId]
      })
      if (mode === 'quiet') {
        a.fill!.outcome = 'quiet'
        raw.patchCardMessage.mockRejectedValueOnce(new Error('offline'))
        owed.push(a)
        await bridge.drainReplies(APP)
        expect(sent.has(a.deliveryId)).toBe(false)
        await bridge.drainReplies(APP)
        expect(sent.has(a.deliveryId)).toBe(true)
        expect(raw.patchCardMessage).toHaveBeenCalledTimes(2)
        const last = JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))
        expect(last).toContain('已收到消息，暂时未能生成回复。')
        expect(last).not.toContain('without a public result')
        return
      }
      const report = answeredRow(9, 'oc_dm', 'report:late')
      report.deliveryId = 'report:late'
      report.messageId = ''
      report.fill!.turnStartedAt = 1
      if (mode === 'disabled' || mode === 'other app') {
        if (mode === 'disabled') {
          vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '0')
        } else {
          vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', 'other')
        }
        owed.push(report, a)
        await bridge.drainReplies(APP)
        expect(sent.size).toBe(2)
        expect(raw.patchCardMessage).not.toHaveBeenCalled()
        expect(store.hasPendingStatusCard(APP, 'original')).toBe(true)
        return
      }
      let release!: () => void
      const barrier = new Promise<void>((resolve) => {
        release = resolve
      })
      if (mode === 'race' || mode === 'retry') {
        raw.patchCardMessage.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
          if (mode === 'retry') {
            throw new Error('offline')
          }
          await barrier
        })
      }
      owed.push(a)
      await bridge.drainReplies(APP)
      if (mode === 'race') {
        await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(2))
        owed.push(report)
        const draining = bridge.drainReplies(APP)
        await new Promise((resolve) => setImmediate(resolve))
        const count = raw.patchCardMessage.mock.calls.length
        release()
        await draining
        expect(count).toBe(2)
      }
      await vi.waitFor(
        () => expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain('Completed'),
        { timeout: 2500 }
      )
      if (mode === 'race') {
        expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain('answer 9')
      }
      expect(sent.has(a.deliveryId)).toBe(true)
      expect(raw.replyMessage).not.toHaveBeenCalled()
    } finally {
      close()
    }
  }
)
