// A teammate's read state on a shared bot (the real items store, bots DB worker, bot controller and owner
// methods): their calls move only their own cursor, marks and fence, over their own items, judged by the
// events they didn't make; the owner's calls never touch theirs.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { parseBotItemEventId } from '../../../../shared/bots/bot-items'
import {
  ACTOR,
  BOT_ID,
  openReadStateHost,
  type ReadStateHost
} from './bots-items-owner-read-state.test-fixture'

const MATE = 'usr_mate'
const MATE_ACTOR = { kind: 'owner', person: { accountId: MATE, name: 'Mate' } } as const
const OWNER = { kind: 'owner' } as const
const OTHER = 'usr_other'
const share = (accountId: string, name: string) => ({
  kind: 'account' as const,
  shareId: `share-${accountId}`,
  accountId,
  name,
  email: `${accountId}@example.com`,
  addedAt: 1,
  acceptedAt: 1
})
const SHARES: Bot['shares'] = [share(MATE, 'Mate'), share(OTHER, 'Other')]

const NOW = 1_800_000_000_000
const hosts: ReadStateHost[] = []
beforeEach(() => {
  // A fixed clock for item activity and comments, with timers left real for the store's worker.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
  hosts.splice(0).forEach((host) => host.dispose())
})

function host(): ReadStateHost {
  const opened = openReadStateHost()
  hosts.push(opened)
  opened.seedBot({ shares: SHARES })
  return opened
}

/** An item in Needs you acting for `account` (null: the owner's own), asking a question; its newest event. */
async function asking(h: ReadStateHost, title: string, account: string | null) {
  const { uid } = await h.remote.add(
    {
      ownerBotId: BOT_ID,
      chatId: ACTOR.chatId,
      source: { kind: 'chat', title: null },
      actsForAccounts: account === null ? null : [account],
      title,
      status: 'working',
      links: []
    },
    ACTOR
  )
  const { eventId } = await h.remote.set(uid, { status: 'needs_you', comment: 'Which one?' }, ACTOR)
  return { uid, ol: eventId! }
}

const cursor = (reply: { seenEventId: string }) => parseBotItemEventId(reply.seenEventId)!

function ownerState(bot: Bot): string {
  return JSON.stringify([bot.itemsSeen, bot.itemActivityMarks, bot.itemIntentFence])
}

function mateState(bot: Bot): string {
  return JSON.stringify([
    bot.itemsSeenBy?.[MATE],
    bot.itemActivityMarksBy?.[MATE],
    bot.itemIntentFenceBy?.[MATE]
  ])
}

it("keeps a teammate's read state and the owner's apart, each call writing only its caller's", async () => {
  const h = host()
  const mine = await asking(h, 'Owner ask', null)
  const theirs = await asking(h, 'Mate ask', MATE)
  await h.mark({ marks: { [mine.uid]: { seen: mine.ol } }, intent: { client: 'win-1', seq: 1 } })
  const owner = ownerState(h.bot())

  // The same client id on the teammate's side is their own: never refused by the owner's fence.
  const reply = await h
    .as(MATE)
    .mark({ marks: { [theirs.uid]: { seen: theirs.ol } }, intent: { client: 'win-1', seq: 1 } })
  expect(reply.marks).toEqual({ [theirs.uid]: { seen: theirs.ol } })
  await h.as(MATE).opened({})
  expect(h.bot().itemsSeenBy?.[MATE]).toBeGreaterThan(0)
  expect(ownerState(h.bot())).toBe(owner)
  expect(h.bot().itemIntentFenceBy?.[MATE]).toEqual([['win-1', 1]])
  expect(h.bot().itemActivityMarksBy?.[MATE]).toEqual({ [theirs.uid]: { seen: theirs.ol } })

  const mate = mateState(h.bot())
  await h.opened({})
  await h.mark({ marks: { [mine.uid]: null }, intent: { client: 'win-1', seq: 2 } })
  // Another teammate's calls are theirs alone too.
  await h
    .as(OTHER)
    .mark({ marks: { [mine.uid]: { seen: mine.ol } }, intent: { client: 'win-1', seq: 1 } })
  expect(h.bot().itemIntentFenceBy?.[OTHER]).toEqual([['win-1', 1]])
  expect(mateState(h.bot())).toBe(mate)
  expect(h.bot().itemIntentFence).toEqual([['win-1', 2]])
})

it("keeps a teammate's item unread to them after the owner's reply, never after their own", async () => {
  const h = host()
  const item = await asking(h, 'Mate ask', MATE)
  // The owner's own item is outside their scope: it never holds their cursor back.
  await asking(h, 'Owner ask', null)
  const mate = h.as(MATE)
  // Unread to them: their visit stops below it.
  expect(cursor(await mate.opened({}))).toBe(item.ol - 1)
  await mate.mark({ marks: { [item.uid]: { seen: item.ol } } })

  // Their own note leaves it read: the visit moves past it.
  const own = await h.remote.ownerComment(
    item.uid,
    'Noting',
    MATE_ACTOR,
    [],
    NOW,
    undefined,
    undefined,
    true
  )
  expect(cursor(await mate.opened({}))).toBe(own.eventId)

  // The owner's note is someone else's to them: unread again, so their visit stops below it.
  const reply = await h.remote.ownerComment(
    item.uid,
    'Done?',
    OWNER,
    [],
    NOW,
    undefined,
    undefined,
    true
  )
  expect(cursor(await mate.opened({}))).toBe(reply.eventId! - 1)
  // A mark the cursor covered is dropped; none reads the owner's note.
  expect(h.bot().itemActivityMarksBy?.[MATE]?.[item.uid]?.seen ?? 0).toBeLessThan(reply.eventId!)
})

it('writes nothing for a teammate whose share is gone, as a reconcile left behind would', async () => {
  const h = host()
  const item = await asking(h, 'Mate ask', MATE)
  h.seedBot({ shares: [] })
  const before = JSON.stringify(h.bot())
  await h.reads.edit(BOT_ID, { marks: { [item.uid]: { seen: item.ol } }, reader: MATE })
  await h.reads.edit(BOT_ID, { reader: MATE })
  expect(JSON.stringify(h.bot())).toBe(before)
})

it("ends a teammate's pending reconcile, and the owner's, when the bot is deleted", async () => {
  const h = host()
  const item = await asking(h, 'Mate ask', MATE)
  // No snapshot: each call lands its marks and leaves a reconcile for its own person.
  h.beforeSnapshot.run = () => {
    throw new Error('store busy')
  }
  await h.reads.edit(BOT_ID, { marks: { [item.uid]: { seen: item.ol } }, reader: MATE })
  await h.reads.edit(BOT_ID, { marks: { [item.uid]: { seen: item.ol } } })
  expect(h.reads.pendingReconciles).toBe(2)
  h.reads.botDeleted(BOT_ID)
  expect(h.reads.pendingReconciles).toBe(0)
})

it("keeps a teammate's mark on another person's item they read, which never holds their cursor back", async () => {
  const h = host()
  // In order: another person's unread item, the teammate's own unread one, another person's they read.
  const unread = await asking(h, 'Owner ask', null)
  const own = await asking(h, 'Mate ask', MATE)
  const read = await asking(h, 'Owner later ask', null)
  const mate = h.as(MATE)
  await mate.mark({ marks: { [read.uid]: { seen: read.ol } } })
  // A fresh snapshot keeps the mark, and their own unread item alone holds the cursor.
  expect(cursor(await mate.opened({}))).toBe(own.ol - 1)
  expect(h.bot().itemActivityMarksBy?.[MATE]?.[read.uid]).toEqual({ seen: read.ol })
  expect(unread.ol).toBeLessThan(own.ol)
  // Once that item leaves Needs you, its mark goes as any other.
  await h.remote.ownerStatus({ uids: [read.uid], to: 'done' }, OWNER)
  await mate.opened({})
  expect(h.bot().itemActivityMarksBy?.[MATE]).not.toHaveProperty(read.uid)
})

it("never moves a teammate's cursor past the shared bot's own newest event", async () => {
  const h = host()
  const own = await asking(h, 'Mate ask', MATE)
  const mate = h.as(MATE)
  await mate.mark({ marks: { [own.uid]: { seen: own.ol } } })
  // A newer event on a bot not shared with them.
  await h.remote.add(
    {
      ownerBotId: 'b-unshared',
      chatId: 'chat-unshared',
      source: { kind: 'chat', title: null },
      title: 'Elsewhere',
      status: 'working',
      links: []
    },
    { kind: 'bot', botId: 'b-unshared', chatId: 'chat-unshared' }
  )
  expect(cursor(await mate.opened({}))).toBe(own.ol)
})
