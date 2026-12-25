import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  BOT_ITEM_ACTIVITY_MARKS_PER_BOT,
  type BotItemActivityMark
} from '../../../../shared/bots/items/bot-item-activity-marks'
import type { BotItemStatus } from '../../../../shared/bots/items/bot-items'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { BotItemWriteRevisions } from '../../../bots/bot-item-write-revisions'
import type { RpcContext } from '../core'
import {
  BOT_ITEM_MARK_FACTS_TIMEOUT_MS,
  withBotItemMarkWrites
} from './bots-items-owner-mark-prune'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'

const profile = vi.hoisted(() => ({ path: '/profiles/a' }))
vi.mock('../../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => profile.path
}))

const BOT = 'mark-bot'
const NOW = 1_800_000_000_000
const mark = BOT_ITEMS_OWNER_METHODS.find((method) => method.name === 'bots.items.owner.mark')!

type Facts = {
  uid: string
  status: BotItemStatus
  snoozedUntil: number | null
  lastActivityAt: number
  othersLastEventId: number
}

let hostMarks: Record<string, BotItemActivityMark>
let items: Map<string, Facts>
let itemsSeen: number
/** Runs while a prune reads the items: what another device does then. */
let duringRead: (() => void) | null
/** How the items read answers: its rows, a failure, or its rows once `until` settles. */
let readAnswer: { kind: 'rows' } | { kind: 'fails' } | { kind: 'held'; until: Promise<void> }
/** Items reads sent to the store. */
let reads: number
/** What the bot write waits on first: the controller's other writes queued ahead of it. */
let beforeUpdate: (() => Promise<void>) | null
let itemsHost: { store: () => unknown; itemWrites: BotItemWriteRevisions }

function fact(uid: string, othersLast: number, overrides: Partial<Facts> = {}): Facts {
  return {
    uid,
    status: 'needs_you',
    snoozedUntil: null,
    lastActivityAt: NOW,
    othersLastEventId: othersLast,
    ...overrides
  }
}

/** The owner writes an item, as the items host sends it: counted before it reaches the store. */
function writeItem(item: Facts): void {
  itemsHost.itemWrites.sent('set', [item.uid])
  items.set(item.uid, item)
}

function itemsHostFake(): typeof itemsHost {
  const store = {
    markFacts: async (_botId: string, uids: readonly string[]) => {
      reads += 1
      // The rows as the read saw them, before anything another device does meanwhile.
      const rows = uids.flatMap((uid) => items.get(uid) ?? [])
      duringRead?.()
      await Promise.resolve()
      if (readAnswer.kind === 'fails') {
        throw new Error('items store gone')
      }
      if (readAnswer.kind === 'held') {
        await readAnswer.until
      }
      return rows
    }
  }
  return { store: () => store, itemWrites: new BotItemWriteRevisions() }
}

function context(): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mark method reads only these runtime ports.
  return {
    caller: { kind: 'paired-device', deviceId: 'owner-phone' },
    pairedDeviceId: 'owner-phone',
    runtime: {
      bots: {
        assertEnabled: () => {},
        list: () => [{ id: BOT, itemActivityMarks: hostMarks }],
        // No write queue of its own: the order of mark writes is the method's to keep.
        update: async (
          _id: string,
          edit: (bot: {
            id: string
            itemActivityMarks: typeof hostMarks
            itemsSeen: number
          }) => { itemActivityMarks: typeof hostMarks } | null
        ) => {
          await beforeUpdate?.()
          const patch = edit({ id: BOT, itemActivityMarks: hostMarks, itemsSeen })
          hostMarks = patch?.itemActivityMarks ?? hostMarks
          return { itemActivityMarks: hostMarks }
        }
      },
      botItems: itemsHost
    }
  } as unknown as RpcContext
}

beforeEach(() => {
  // Snoozes and staleness read the clock: a fixed one, with timers left real for the stores.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  items = new Map()
  itemsSeen = 0
  duringRead = null
  readAnswer = { kind: 'rows' }
  reads = 0
  beforeUpdate = null
  itemsHost = itemsHostFake()
  profile.path = '/profiles/a'
})

afterEach(() => {
  vi.useRealTimers()
})

it("drops a gone item's marks and a passed unread, keeping what still decides a row", async () => {
  items.set('asking', fact('asking', 5, { lastActivityAt: NOW - 6 * 86_400_000 }))
  items.set('moved', fact('moved', 9))
  items.set('answered', fact('answered', 7, { status: 'working' }))
  // Marked read again at the same event after a clear: as it was before, and still current.
  items.set('restored', fact('restored', 4))
  hostMarks = {
    asking: { unread: 5 },
    moved: { seen: 2, unread: 5 },
    answered: { cleared: 3 },
    deleted: { seen: 1 },
    restored: { seen: 4, unread: 4 }
  }
  await mark.handler(
    { botId: BOT, marks: {}, prune: ['asking', 'moved', 'answered', 'deleted', 'restored'] },
    context()
  )
  expect(hostMarks).toEqual({
    asking: { unread: 5 },
    moved: { seen: 2 },
    restored: { seen: 4, unread: 4 }
  })
})

it('prunes a verified mark before the per-bot cap evicts, so an older mark that still decides a row stays', async () => {
  // x left Needs you; a, the oldest mark, is a manual unread that still decides its row.
  items.set('x', fact('x', 5, { status: 'working' }))
  hostMarks = { a: { unread: 5 }, x: { unread: 5 } }
  for (let index = 0; Object.keys(hostMarks).length < BOT_ITEM_ACTIVITY_MARKS_PER_BOT; index++) {
    hostMarks[`choice-${index}`] = { cleared: 1 }
  }
  await mark.handler({ botId: BOT, marks: { y: { seen: 6 } }, prune: ['x'] }, context())
  expect(hostMarks.x).toBeUndefined()
  expect(hostMarks.a).toEqual({ unread: 5 })
  expect(hostMarks.y).toEqual({ seen: 6 })
  expect(Object.keys(hostMarks)).toHaveLength(BOT_ITEM_ACTIVITY_MARKS_PER_BOT)
})

it('keeps an unread mark on an item another device un-snoozed, which a stale window still holds snoozed', async () => {
  // This window's list still holds x snoozed, so it asks to drop x's unread; another device has since un-snoozed
  // it and marked it unread.
  items.set('x', fact('x', 6))
  items.set('y', fact('y', 6, { snoozedUntil: NOW + 60_000 }))
  hostMarks = { x: { unread: 6 }, y: { unread: 6 } }
  await mark.handler({ botId: BOT, marks: {}, prune: ['x', 'y'] }, context())
  expect(hostMarks).toEqual({ x: { unread: 6 } })
})

it('keeps cleared rows hidden when old unread items fill the mark cap', async () => {
  const unread = Array.from(
    { length: BOT_ITEM_ACTIVITY_MARKS_PER_BOT - 1 },
    (_, index) => [`unread-${index}`, { unread: 5 }] as const
  )
  hostMarks = { oldClear: { cleared: 3 }, ...Object.fromEntries(unread) }

  await mark.handler({ botId: BOT, marks: { newClear: { cleared: 6 } } }, context())

  expect(hostMarks.oldClear).toEqual({ cleared: 3 })
  expect(hostMarks.newClear).toEqual({ cleared: 6 })
  expect(hostMarks['unread-0']).toBeUndefined()
  expect(Object.keys(hostMarks)).toHaveLength(BOT_ITEM_ACTIVITY_MARKS_PER_BOT)
})

it("keeps a read the bot's cursor covers while its item still needs you", async () => {
  // B's open visit holds cursor e3 and shows x read by its mark at e5; A's visit, on the bot's cursor e5, asks to
  // drop the mark as covered. B's row must not flip back to unread.
  items.set('x', fact('x', 5))
  itemsSeen = 5
  hostMarks = { x: { seen: 5 } }
  const result = await mark.handler({ botId: BOT, marks: {}, prune: ['x'] }, context())
  expect(hostMarks).toEqual({ x: { seen: 5 } })
  expect(result).toEqual({ marks: { x: { seen: 5 } } })
})

it('never prunes an item the same call writes, and lands the edits unverified when the items read fails', async () => {
  items.set('x', fact('x', 5, { status: 'done' }))
  hostMarks = { x: { cleared: 2 }, z: { seen: 1 } }
  expect(
    await mark.handler({ botId: BOT, marks: { x: { cleared: 5 } }, prune: ['x', 'z'] }, context())
  ).toEqual({ marks: { x: { cleared: 5 } } })
  readAnswer = { kind: 'fails' }
  hostMarks = { x: { cleared: 2 }, z: { seen: 1 } }
  expect(
    await mark.handler({ botId: BOT, marks: { x: { cleared: 6 } }, prune: ['z'] }, context())
  ).toEqual({ marks: { x: { cleared: 6 }, z: { seen: 1 } }, pruneUnverified: true })
  expect(hostMarks).toEqual({ x: { cleared: 6 }, z: { seen: 1 } })
})

it('gives up on an items read past its bound, and sends no other read for the bot until it answers', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
  items.set('x', fact('x', 5, { status: 'done' }))
  hostMarks = { x: { cleared: 2 } }
  const stuck = Promise.withResolvers<void>()
  readAnswer = { kind: 'held', until: stuck.promise }
  const slow = mark.handler({ botId: BOT, marks: { y: { seen: 3 } }, prune: ['x'] }, context())
  await vi.advanceTimersByTimeAsync(BOT_ITEM_MARK_FACTS_TIMEOUT_MS)
  expect(await slow).toEqual({
    marks: { x: { cleared: 2 }, y: { seen: 3 } },
    pruneUnverified: true
  })
  // The worker still holds that read: asking again queues nothing behind it, and the bot's writes go on.
  readAnswer = { kind: 'rows' }
  expect(await mark.handler({ botId: BOT, marks: {}, prune: ['x'] }, context())).toEqual({
    marks: { x: { cleared: 2 }, y: { seen: 3 } },
    pruneUnverified: true
  })
  expect(reads).toBe(1)
  stuck.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(await mark.handler({ botId: BOT, marks: {}, prune: ['x'] }, context())).toEqual({
    marks: { y: { seen: 3 } }
  })
  expect(reads).toBe(2)
})

it('prunes nothing from rows an item write may have changed while the bot write waited', async () => {
  // x is snoozed with an unread the owner set; this window asks to drop it. The read sees x snoozed, then the bot
  // write waits behind another controller write while the owner un-snoozes x: the unread is valid again.
  items.set('x', fact('x', 6, { snoozedUntil: NOW + 60_000 }))
  hostMarks = { x: { unread: 6 } }
  beforeUpdate = async () => {
    beforeUpdate = null
    writeItem(fact('x', 6))
  }
  expect(await mark.handler({ botId: BOT, marks: {}, prune: ['x'] }, context())).toEqual({
    marks: { x: { unread: 6 } },
    pruneUnverified: true
  })
  // Out of Needs you when read, back in it before the write: the mark is kept the same way.
  items.set('y', fact('y', 6, { status: 'working' }))
  hostMarks = { y: { cleared: 4 } }
  beforeUpdate = async () => {
    beforeUpdate = null
    writeItem(fact('y', 6))
  }
  expect(await mark.handler({ botId: BOT, marks: {}, prune: ['y'] }, context())).toEqual({
    marks: { y: { cleared: 4 } },
    pruneUnverified: true
  })
  // A profile switch meanwhile: the rows were another profile's items.
  beforeUpdate = async () => {
    beforeUpdate = null
    profile.path = '/profiles/b'
  }
  expect(await mark.handler({ botId: BOT, marks: {}, prune: ['y'] }, context())).toEqual({
    marks: { y: { cleared: 4 } },
    pruneUnverified: true
  })
  // An item write sent before the read is in the rows: y answered, nothing written meanwhile, so the ask prunes.
  writeItem(fact('y', 6, { status: 'working' }))
  expect(await mark.handler({ botId: BOT, marks: {}, prune: ['y'] }, context())).toEqual({
    marks: {}
  })
})

it('reads no items, and has nothing to verify, when no asked item has a mark', async () => {
  readAnswer = { kind: 'fails' }
  hostMarks = { x: { cleared: 2 } }
  expect(
    await mark.handler({ botId: BOT, marks: { y: { seen: 1 } }, prune: ['gone', 'z'] }, context())
  ).toEqual({ marks: { x: { cleared: 2 }, y: { seen: 1 } } })
  expect(reads).toBe(0)
})

it("runs a bot's mark writes in order, past one that failed", async () => {
  const order: string[] = []
  const first = Promise.withResolvers<void>()
  const failed = withBotItemMarkWrites(BOT, async () => {
    order.push('first start')
    await first.promise
    order.push('first end')
    throw new Error('write failed')
  })
  const next = withBotItemMarkWrites(BOT, async () => {
    order.push('next')
    return 'landed'
  })
  // Another bot's writes never wait on this one.
  expect(await withBotItemMarkWrites('other-bot', async () => 'other')).toBe('other')
  await Promise.resolve()
  expect(order).toEqual(['first start'])
  first.resolve()
  await expect(failed).rejects.toThrow('write failed')
  expect(await next).toBe('landed')
  expect(order).toEqual(['first start', 'first end', 'next'])
})

it('reads the clock for snoozes at the write, after the items read', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
  // x's snooze ends while the read is under way: at the write it is listed again, so its unread stays.
  items.set('x', fact('x', 6, { snoozedUntil: NOW + 300 }))
  hostMarks = { x: { unread: 6 } }
  const read = Promise.withResolvers<void>()
  readAnswer = { kind: 'held', until: read.promise }
  const pruning = mark.handler({ botId: BOT, marks: {}, prune: ['x'] }, context())
  await vi.advanceTimersByTimeAsync(500)
  read.resolve()
  expect(await pruning).toEqual({ marks: { x: { unread: 6 } } })
})

it('lands a mark another device writes during the items read after the prune, so it survives', async () => {
  items.set('x', fact('x', 6, { snoozedUntil: NOW + 60_000 }))
  hostMarks = { x: { unread: 6 } }
  const host = context()
  let peer: Promise<unknown> | null = null
  duringRead = () => {
    duringRead = null
    // Another device marks x unread again while this prune reads the items.
    peer = mark.handler({ botId: BOT, marks: { x: { unread: 8 } } }, host)
  }
  await mark.handler({ botId: BOT, marks: {}, prune: ['x'] }, host)
  await peer
  expect(hostMarks).toEqual({ x: { unread: 8 } })
})

it('reads the facts of only the named items of the bot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-item-marks-'))
  const store = BotItemsStore.open(join(dir, 'items.sqlite'))
  try {
    const add = (ownerBotId: string) =>
      store.add(
        {
          ownerBotId,
          chatId: 'chat-1',
          source: { kind: 'home', title: null },
          title: 'An item',
          status: 'working',
          links: []
        },
        { kind: 'bot', botId: ownerBotId, chatId: 'chat-1' }
      ).uid
    const mine = add(BOT)
    const other = add('other-bot')
    add(BOT)
    const facts = store.markFacts(BOT, [mine, other, 'missing'])
    expect(facts).toHaveLength(1)
    expect(facts[0]).toMatchObject({ uid: mine, status: 'working', snoozedUntil: null })
    expect(facts[0]!.othersLastEventId).toBeGreaterThan(0)
  } finally {
    store.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
