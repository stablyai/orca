// A bot's read-state calls on a busy host (the real items store, bots DB worker, bot controller and owner methods):
// another bot's item writes, in every try, leave its snapshot standing, while the owner's writes that can make one
// of its own items count again cost a retry on a fresh snapshot (#56956's guard, kept for read-state edits).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotItemAddInput } from '../../../bots/bot-items-input'
import { botItemWriteSlot } from '../../../bots/bot-item-write-revisions'
import {
  ACTOR,
  BOT_ID,
  DAY_MS,
  openReadStateHost,
  type ReadStateHost
} from './bots-items-owner-read-state.test-fixture'

const OWNER = { kind: 'owner' } as const
const BUSY_BOT = 'busy'
const BUSY_ACTOR = { kind: 'bot', botId: BUSY_BOT, chatId: 'busy-chat' } as const
/** Fixed uids, so which items share a write slot is decided here: each has a slot of its own. */
const WATCHED = 'item-watched'
const BUSY = ['item-busy-1', 'item-busy-2', 'item-busy-3'] as const
const e = (id: number) => `e${id}`

const NOW = 1_800_000_000_000
const hosts: ReadStateHost[] = []
beforeEach(() => {
  // Snoozes read the clock: a fixed one, with timers left real for the store's worker.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
  hosts.splice(0).forEach((host) => host.dispose())
})

function host(): ReadStateHost {
  const opened = openReadStateHost()
  hosts.push(opened)
  return opened
}

/** An item of `botId` in Needs you since `at`, and its newest event by anyone but the owner. */
async function item(
  h: ReadStateHost,
  botId: string,
  uid: string,
  at?: number
): Promise<{ uid: string; ol: number }> {
  const actor = botId === BOT_ID ? ACTOR : BUSY_ACTOR
  const input: BotItemAddInput = {
    uid,
    ownerBotId: botId,
    chatId: actor.chatId,
    source: { kind: 'chat', title: null },
    title: uid,
    status: 'working',
    links: []
  }
  await h.remote.add(input, actor, at)
  const { eventId } = await h.remote.set(uid, { status: 'needs_you' }, actor, at)
  return { uid, ol: eventId! }
}

it('keeps the fixture items and bots in the slots the tests rely on', () => {
  const items = [WATCHED, ...BUSY].map(botItemWriteSlot)
  expect(new Set(items).size).toBe(items.length)
  expect(botItemWriteSlot(BOT_ID)).not.toBe(botItemWriteSlot('elsewhere'))
})

it("lands a bot's read-state calls while another bot's items are written in every try", async () => {
  const h = host()
  const watched = await item(h, BOT_ID, WATCHED)
  const [first, second, third] = await Promise.all(BUSY.map((uid) => item(h, BUSY_BOT, uid)))
  h.seedBot({ itemActivityMarks: { gone: { seen: 1 } } })
  const before = h.writes.value
  let fresh = 0
  // Between each snapshot and its edit, the busy bot's items change in every way but a move into Needs you.
  h.beforeEdit.run = async () => {
    fresh += 1
    await item(h, BUSY_BOT, `item-fresh-${fresh}`)
    await h.remote.comment(first.uid, 'progress', BUSY_ACTOR)
    await h.remote.set(second.uid, { title: 'Renamed' }, BUSY_ACTOR)
    await h.remote.ownerComment(second.uid, 'looks good', OWNER)
    await h.remote.ownerSnooze(
      { items: [{ uid: third.uid, othersLastEventId: 0 }], until: null },
      OWNER
    )
    await h.remote.ownerStatus({ uids: [first.uid], to: 'done' }, OWNER)
    await h.remote.reassign(
      third.uid,
      { kind: 'bot', botId: 'elsewhere', name: 'Elsewhere' },
      OWNER
    )
  }

  const reply = await h.mark({ marks: { [watched.uid]: { seen: watched.ol } }, prune: ['gone'] })
  expect(reply.marks).toEqual({ [watched.uid]: { seen: watched.ol } })
  expect(reply).not.toHaveProperty('pruneUnverified')
  expect(h.bot().itemsSeen).toBeGreaterThanOrEqual(watched.ol)
  expect(h.reads.pendingReconciles).toBe(0)
  // Workspace cleanup's host-wide count still saw every write.
  expect(h.writes.value).toBeGreaterThan(before)
})

type OwnWrite = {
  name: string
  /** The item that counts again once the write lands, made first so the cursor stops below it. */
  setup: (h: ReadStateHost) => Promise<{ uid: string; ol: number }>
  write: (h: ReadStateHost, uid: string) => Promise<unknown>
}

const OWN_WRITES: OwnWrite[] = [
  {
    name: 'an unsnooze',
    setup: async (h) => {
      const made = await item(h, BOT_ID, WATCHED)
      await h.remote.ownerSnooze(
        { items: [{ uid: made.uid, othersLastEventId: made.ol }], until: NOW + DAY_MS },
        OWNER
      )
      return made
    },
    write: (h, uid) =>
      h.remote.ownerSnooze({ items: [{ uid, othersLastEventId: 0 }], until: null }, OWNER)
  },
  {
    name: 'a move back to Needs you',
    setup: async (h) => {
      const made = await item(h, BOT_ID, WATCHED)
      await h.remote.ownerStatus({ uids: [made.uid], to: 'done' }, OWNER)
      return made
    },
    write: (h, uid) => h.remote.ownerStatus({ uids: [uid], to: 'needs_you' }, OWNER)
  },
  {
    name: "the owner's reassign in from another bot",
    setup: (h) => item(h, BUSY_BOT, WATCHED),
    write: (h, uid) => h.remote.reassign(uid, { kind: 'bot', botId: BOT_ID, name: 'Eng' }, OWNER)
  },
  {
    // Assigned to the owner, it stays the bot's Needs you item, its activity refreshed by the owner's event.
    name: "the owner's reassign of an idle item to the owner",
    setup: (h) => item(h, BOT_ID, WATCHED, NOW - 6 * DAY_MS),
    write: (h, uid) => h.remote.reassign(uid, { kind: 'owner' }, OWNER)
  },
  {
    // A plain comment answers no question: the item stays in Needs you, back from its snooze.
    name: "the owner's plain comment on a snoozed item its bot asks a question on",
    setup: async (h) => {
      const made = await item(h, BOT_ID, WATCHED)
      const { eventId } = await h.remote.set(
        made.uid,
        { status: 'needs_you', comment: 'Which one?' },
        ACTOR
      )
      await h.remote.ownerSnooze(
        { items: [{ uid: made.uid, othersLastEventId: eventId! }], until: NOW + DAY_MS },
        OWNER
      )
      return { uid: made.uid, ol: eventId! }
    },
    write: (h, uid) =>
      h.remote.ownerComment(uid, 'A note', OWNER, [], NOW, undefined, undefined, true)
  }
]

it.each(OWN_WRITES)(
  'retries a visit on a fresh snapshot when $name lands between its snapshot and its edit',
  async ({ setup, write }) => {
    const h = host()
    const counted = await setup(h)
    const reads = h.snapshots()
    let once = true
    h.beforeEdit.run = async () => {
      if (once) {
        once = false
        await write(h, counted.uid)
      }
    }
    expect((await h.opened({})).seenEventId).toBe(e(counted.ol - 1))
    // The first snapshot collided, and the second one landed.
    expect(h.snapshots() - reads).toBe(2)
    expect(h.savedCursors.every((cursor) => cursor < counted.ol)).toBe(true)
  }
)
