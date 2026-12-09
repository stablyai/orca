import { describe, expect, it } from 'vitest'
import { BotItemWriteRevisions } from './bot-item-write-revisions'

describe('BotItemWriteRevisions', () => {
  it('moves a read only for writes naming its items', () => {
    const revisions = new BotItemWriteRevisions()
    const read = revisions.itemsRevision(['mine'])
    revisions.sent('comment', ['theirs', 'text'])
    revisions.sent('ownerAnswer', ['theirs', { questionEventId: 1, text: 'Yes' }])
    revisions.sent('ownerStatus', [{ uids: ['theirs'], to: 'done' }])
    revisions.sent('markFacts', ['bot', ['mine']])
    revisions.sent('markMailSent', [[1, 2]])
    revisions.sent('add', [{ ownerBotId: 'bot', title: 'fresh' }])
    expect(revisions.itemsUnchanged(read)).toBe(true)

    revisions.sent('ownerAnswer', ['mine', { questionEventId: 1, text: 'Yes' }])
    expect(revisions.itemsUnchanged(read)).toBe(false)

    const afterAnswer = revisions.itemsRevision(['mine'])
    revisions.sent('reassign', ['mine', { kind: 'owner' }])
    expect(revisions.itemsUnchanged(afterAnswer)).toBe(false)
  })

  it('moves a read for every list a write names its items in', () => {
    const revisions = new BotItemWriteRevisions()
    const status = revisions.itemsRevision(['a', 'b'])
    revisions.sent('ownerStatus', [{ uids: ['b'], to: 'needs_you' }])
    expect(revisions.itemsUnchanged(status)).toBe(false)

    const snooze = revisions.itemsRevision(['c'])
    revisions.sent('ownerSnooze', [{ items: [{ uid: 'c', othersLastEventId: 1 }], until: null }])
    expect(revisions.itemsUnchanged(snooze)).toBe(false)

    const chosen = revisions.itemsRevision(['d'])
    revisions.sent('add', [{ uid: 'd', ownerBotId: 'bot' }])
    expect(revisions.itemsUnchanged(chosen)).toBe(false)
  })

  it('moves every read for a write whose items it cannot tell', () => {
    const revisions = new BotItemWriteRevisions()
    for (const [op, args] of [
      ['waitEnded', [{ id: 'automation' }]],
      ['set', [undefined]],
      ['ownerStatus', [{ to: 'done' }]],
      ['ownerSnooze', [{ items: [{}], until: null }]]
    ] as const) {
      const read = revisions.itemsRevision(['mine'])
      revisions.sent(op, args)
      expect(revisions.itemsUnchanged(read), op).toBe(false)
    }
    const read = revisions.itemsRevision(['mine'])
    revisions.closed()
    expect(revisions.itemsUnchanged(read)).toBe(false)
  })
})
