import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotItemActivityMark } from '../../../../shared/bots/bot-item-activity-marks'
import type { BotItemStatus } from '../../../../shared/bots/bot-items'
import { BotItemsStore } from '../../../bots/bot-items-store'
import type { RpcContext } from '../core'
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
/** Runs while a prune reads the items: what another device does then. */
let duringRead: (() => void) | null
let readFails: boolean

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
  // The bot write queue, as the controller keeps it: one edit at a time, an async one included.
  let queue: Promise<unknown> = Promise.resolve()
  const store = {
    markFacts: async (_botId: string, uids: readonly string[]) => {
      duringRead?.()
      if (readFails) {
        throw new Error('items store gone')
      }
      return uids.flatMap((uid) => items.get(uid) ?? [])
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mark method reads only these runtime ports.
  return {
    caller: { kind: 'paired-device', deviceId: 'owner-phone' },
    pairedDeviceId: 'owner-phone',
    runtime: {
      bots: {
        assertEnabled: () => {},
        update: (
          _id: string,
          edit: (bot: {
            id: string
            itemActivityMarks: typeof hostMarks
            itemsSeen: number
          }) => Promise<{ itemActivityMarks: typeof hostMarks } | null>
        ) => {
          const run = queue.then(async () => {
            const patch = await edit({ id: BOT, itemActivityMarks: hostMarks, itemsSeen: 0 })
            hostMarks = patch?.itemActivityMarks ?? hostMarks
            return { itemActivityMarks: hostMarks }
          })
          queue = run
          return run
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
  duringRead = null
  readFails = false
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

it('never prunes an item the same call writes, and lands the edits when the items read fails', async () => {
  items.set('x', fact('x', 5, { status: 'done' }))
  hostMarks = { x: { cleared: 2 }, z: { seen: 1 } }
  await mark.handler({ botId: BOT, marks: { x: { cleared: 5 } }, prune: ['x', 'z'] }, context())
  expect(hostMarks).toEqual({ x: { cleared: 5 } })
  readFails = true
  hostMarks = { x: { cleared: 2 }, z: { seen: 1 } }
  await mark.handler({ botId: BOT, marks: { x: { cleared: 6 } }, prune: ['z'] }, context())
  expect(hostMarks).toEqual({ x: { cleared: 6 }, z: { seen: 1 } })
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
