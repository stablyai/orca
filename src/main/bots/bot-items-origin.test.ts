// Persistence: an item's origin round-trips on its `made` event, and `--root-key` lists by it.
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../shared/bots/bot-items'
import {
  botItemEventsForClient,
  botItemsForClient
} from '../runtime/rpc/methods/bots-items-waiting-compat'
import { afterEach, expect, it } from 'vitest'
import type { BotItemOrigin } from '../../shared/bots/bot-item-origin'
import type { BotItemBotActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }
const ORIGIN: BotItemOrigin = {
  rootKey: 'orca_session_id:home:item-1',
  kind: 'owner',
  at: 1_764_028_800_000,
  request: 'Build a board'
}

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function add(store: BotItemsStore, title: string, origin?: BotItemOrigin): string {
  return store.add(
    {
      ownerBotId: BOT.botId,
      chatId: BOT.chatId,
      source: { kind: 'home', title: null },
      title,
      status: 'planned',
      links: [],
      ...(origin ? { origin } : {})
    },
    BOT
  ).uid
}

it("keeps an item's origin on its made event and lists a request's items by its key", () => {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const first = add(store, 'Build the plugin', ORIGIN)
  const second = add(store, 'File the issue', ORIGIN)
  const other = add(store, 'Unrelated', { ...ORIGIN, rootKey: 'orca_session_id:home:item-2' })
  // An item made before Orca recorded origins has none, and still reads and lists.
  const old = add(store, 'Made before origins')

  expect(store.originsOf([first, other, old])).toEqual({
    [first]: ORIGIN,
    [other]: { ...ORIGIN, rootKey: 'orca_session_id:home:item-2' }
  })

  // The version-guarded read carries the origin, and a checked update never moves the item out of its request.
  const shown = store.showRows(first, 0, 10).rows
  expect(shown.origins?.[first]).toEqual(ORIGIN)
  store.set(first, { status: 'working', expectedVersion: shown.items[0]!.version }, BOT)
  expect(store.showRows(first, 0, 10).rows.origins?.[first]).toEqual(ORIGIN)
  const page = store.list({
    botId: BOT.botId,
    statuses: ['planned', 'working'],
    rootKey: ORIGIN.rootKey,
    limit: 10
  })
  expect(page.items.map((item) => item.uid).toSorted()).toEqual([first, second].toSorted())
  expect(page.counts).toEqual({ planned: 1, working: 1 })
  expect(
    store.list({ botId: BOT.botId, statuses: ['planned'], limit: 10 }).items.map((i) => i.uid)
  ).toContain(old)
})

it('keeps the owner’s words from a teammate the bot is shared with, in the item and its made event', () => {
  const origin = { rootKey: 'home:u1', kind: 'owner' as const, at: 1, request: 'Private words' }
  const item = makeTestBotItem(4, { origin })
  const made: BotItemEvent = {
    id: 'e1',
    kind: 'made',
    actor: { kind: 'bot', botId: 'b', chatId: 'c' },
    data: { title: 'T', origin },
    at: 1
  }
  const share = { kind: 'bot-share' as const, botId: 'b', accountId: 'acct-1' }
  const kept = { ...origin, request: null }
  expect(botItemsForClient([item], { callerScope: share })[0]!.origin).toEqual(kept)
  expect(botItemEventsForClient([made], { callerScope: share })[0]!.data.origin).toEqual(kept)
  expect(botItemsForClient([item], {})[0]!.origin).toEqual(origin)
  expect(botItemEventsForClient([made], {})[0]!.data.origin).toEqual(origin)
})
