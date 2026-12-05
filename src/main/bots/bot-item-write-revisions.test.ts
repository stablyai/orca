import { describe, expect, it } from 'vitest'
import { BotItemWriteRevisions } from './bot-item-write-revisions'

const BOT = 'bot-a'
const ROWS = ['mine']
const BOT_ACTOR = { kind: 'bot', botId: 'bot-b', chatId: 'chat-b' }
const OWNER = { kind: 'owner' }

describe('BotItemWriteRevisions', () => {
  it("leaves a bot's snapshot standing for writes that can't make its items count below it", () => {
    const revisions = new BotItemWriteRevisions()
    const read = revisions.readStateRevision()
    // A bot's or Orca's writes, to any item, its own included: each appends an event above the snapshot's newest.
    revisions.sent('add', [{ uid: 'mine', ownerBotId: BOT }, BOT_ACTOR])
    revisions.sent('comment', ['mine', 'text', BOT_ACTOR])
    revisions.sent('set', ['theirs', { status: 'needs_you' }, BOT_ACTOR])
    revisions.sent('close', ['mine', 'done', undefined, BOT_ACTOR])
    revisions.sent('reassign', ['theirs', { kind: 'bot', botId: BOT, name: 'A' }, BOT_ACTOR])
    revisions.sent('usageLimitWait', ['mine', 'text'])
    // The owner's, on another bot's items, or moving items out of Needs you.
    revisions.sent('ownerSnooze', [
      { items: [{ uid: 'theirs', othersLastEventId: 1 }], until: null }
    ])
    revisions.sent('ownerComment', ['theirs', 'text', OWNER])
    revisions.sent('ownerStatus', [{ uids: ['mine'], to: 'done' }, OWNER])
    revisions.sent('reassign', ['theirs', { kind: 'owner' }, OWNER])
    revisions.sent('reassign', ['theirs', { kind: 'bot', botId: 'bot-b', name: 'B' }, OWNER])
    revisions.sent('markMailSent', [[1, 2]])
    expect(revisions.readStateUnchanged(read, BOT, ROWS)).toBe(true)
  })

  it("unsettles a bot's snapshot for the owner's writes that can make one of its items count below it", () => {
    for (const [op, args] of [
      ['ownerSnooze', [{ items: [{ uid: 'mine', othersLastEventId: 1 }], until: null }]],
      ['ownerComment', ['mine', 'text', OWNER]],
      ['ownerStatus', [{ uids: ['theirs'], to: 'needs_you' }, OWNER]],
      ['reassign', ['theirs', { kind: 'bot', botId: BOT, name: 'A' }, OWNER]],
      // Assigned to the owner, it stays the bot's, its activity refreshed.
      ['reassign', ['mine', { kind: 'owner' }, OWNER]]
    ] as const) {
      const revisions = new BotItemWriteRevisions()
      const read = revisions.readStateRevision()
      revisions.sent(op, args)
      expect(revisions.readStateUnchanged(read, BOT, ROWS), op).toBe(false)
      // A snapshot read after the write stands.
      expect(revisions.readStateUnchanged(revisions.readStateRevision(), BOT, ROWS), op).toBe(true)
    }
  })

  it('unsettles every snapshot for a write whose items it cannot tell, and once the store closes', () => {
    for (const [op, args] of [
      ['waitEnded', [{ id: 'automation' }]],
      ['ownerComment', [undefined]],
      ['ownerSnooze', [{ items: [{}], until: null }]],
      ['ownerStatus', [{ uids: ['theirs'] }, OWNER]],
      ['ownerStatus', [undefined, OWNER]],
      ['reassign', ['theirs', { kind: 'bot' }, OWNER]],
      ['reassign', ['theirs', { kind: 'owner' }, undefined]]
    ] as const) {
      const revisions = new BotItemWriteRevisions()
      const read = revisions.readStateRevision()
      revisions.sent(op, args)
      expect(revisions.readStateUnchanged(read, BOT, ROWS), op).toBe(false)
    }
    const revisions = new BotItemWriteRevisions()
    const read = revisions.readStateRevision()
    const before = revisions.value
    revisions.closed()
    expect(revisions.readStateUnchanged(read, BOT, ROWS)).toBe(false)
    expect(revisions.value).toBeGreaterThan(before)
  })
})
