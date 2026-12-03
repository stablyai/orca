import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotItemActivityMark } from '../../../../shared/bots/bot-item-activity-marks'
import type { BotItemStatus } from '../../../../shared/bots/bot-items'
import { BotItemsStore } from '../../../bots/bot-items-store'
import type { RpcContext } from '../core'
import { BOT_ITEM_MARK_FACTS_TIMEOUT_MS } from './bots-items-owner-mark-prune'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'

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

function context(): RpcContext {
  const store = {
    markFacts: async (_botId: string, uids: readonly string[]) => {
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mark method reads only these runtime ports.
  return {
    caller: { kind: 'paired-device', deviceId: 'owner-phone' },
    pairedDeviceId: 'owner-phone',
    runtime: {
      bots: {
        assertEnabled: () => {},
        // No write queue of its own: the order of mark writes is the method's to keep.
        update: async (
          _id: string,
          edit: (bot: {
            id: string
            itemActivityMarks: typeof hostMarks
            itemsSeen: number
          }) => { itemActivityMarks: typeof hostMarks } | null
        ) => {
          const patch = edit({ id: BOT, itemActivityMarks: hostMarks, itemsSeen })
          hostMarks = patch?.itemActivityMarks ?? hostMarks
          return { itemActivityMarks: hostMarks }
        }
      },
      botItems: { store: () => store }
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
})

afterEach(() => {
  vi.useRealTimers()
})

it("drops a gone item's marks and a passed unread, keeping what still decides a row", async () => {
  items.set('asking', fact('asking', 5))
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

it('keeps an unread mark on an item another device un-snoozed, which a stale window still holds snoozed', async () => {
  // This window's list still holds x snoozed, so it asks to drop x's unread; another device has since un-snoozed
  // it and marked it unread.
  items.set('x', fact('x', 6))
  items.set('y', fact('y', 6, { snoozedUntil: NOW + 60_000 }))
  hostMarks = { x: { unread: 6 }, y: { unread: 6 } }
  await mark.handler({ botId: BOT, marks: {}, prune: ['x', 'y'] }, context())
  expect(hostMarks).toEqual({ x: { unread: 6 } })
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

it("gives up on an items read past its bound, unverified, and the bot's next mark write goes on", async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
  items.set('x', fact('x', 5, { status: 'done' }))
  hostMarks = { x: { cleared: 2 } }
  // A read that never answers.
  readAnswer = { kind: 'held', until: new Promise<void>(() => {}) }
  const slow = mark.handler({ botId: BOT, marks: { y: { seen: 3 } }, prune: ['x'] }, context())
  await vi.advanceTimersByTimeAsync(BOT_ITEM_MARK_FACTS_TIMEOUT_MS)
  expect(await slow).toEqual({
    marks: { x: { cleared: 2 }, y: { seen: 3 } },
    pruneUnverified: true
  })
  readAnswer = { kind: 'rows' }
  await mark.handler({ botId: BOT, marks: {}, prune: ['x'] }, context())
  expect(hostMarks).toEqual({ y: { seen: 3 } })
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
    // Another device un-snoozes x and marks it unread again while this prune reads the items.
    items.set('x', fact('x', 8))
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
