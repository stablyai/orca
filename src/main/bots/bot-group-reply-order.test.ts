import { expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { savePostedReply } from './bot-group-posted-reply.test-fixture'
import { BotGroupStore } from './bot-group-store'

const intent = {
  groupId: 'release',
  sessionId: 'bot-group-member-scout',
  turnId: 'pending',
  threadId: undefined,
  after: 1,
  endedAt: 100
}

it('rebases equal-time posted and pending ties in the same order on reopen', () => {
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const store = new BotGroupStore(db)
  const posted = store.append({
    id: 'posted',
    groupId: 'release',
    author: { kind: 'owner' },
    text: 'Check',
    createdAt: 1,
    turns: [
      {
        botId: 'scout',
        botName: 'Scout',
        agent: 'claude',
        avatar: null,
        operationId: 'posted',
        sessionId: intent.sessionId,
        reply: 'First'
      }
    ]
  })
  const order = { after: 1, reply: 100, tie: 8_639_999_999_999_999 }
  savePostedReply(db, posted, order)
  store.setLatest('release', { authorName: 'Scout', text: 'First', at: 100 }, order)
  store.reserveReplyIntent({ ...intent, reply: 8_640_000_000_000_000 })

  const reopened = new BotGroupStore(db)
  const [pending] = reopened.pendingReplyIntents(0)
  const [wake] = reopened.roomReplies.listBotGroupRoomReplyWakes('release', undefined, {
    first: 1,
    last: 1,
    throughId: 1
  })
  expect(wake.reply?.order.reply).toBe(100)
  expect(wake.reply?.order.tie).toBeLessThan(pending.reply)
  expect(
    reopened.setLatest(
      'release',
      { authorName: 'Scout', text: 'Second', at: 100 },
      { after: 1, reply: 100, tie: pending.reply }
    )
  ).toBe(true)
  expect(reopened.reserveReplyOrder()).toBeGreaterThan(pending.reply)
})

it('keeps an extreme end time out of the live reservation counter', () => {
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const store = new BotGroupStore(db)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(8_640_000_000_000_000)
  onTestFinished(() => {
    clock.mockRestore()
  })
  const first = store.captureReply()()
  store.reserveReplyIntent({ ...intent, ...first })
  clock.mockReturnValue(2_000_000_000_000)
  expect(store.reserveReplyOrder()).toBe(2_000_000_000_000)
  expect(store.reserveReplyOrder()).toBe(2_000_000_000_001)
  expect(store.pendingReplyIntents(0)[0].endedAt).toBe(8_640_000_000_000_000)
})
