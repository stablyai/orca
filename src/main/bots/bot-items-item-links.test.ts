import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { BotItemSchema } from '../../shared/bots/bot-item-schema'
import type { BotItemBotActor } from './bot-items-input'
import type { BotItemsRemote } from './bot-items-ops'
import { migrateSqliteSchema, sqliteSchemaAccess } from '../sqlite/sqlite-schema-write-floor'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { botItemLinkedWords } from '../../shared/bots/bot-item-linked-item'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { botItemsForClient } from '../runtime/rpc/methods/bots-items-waiting-compat'
import { BOT_ITEMS_MIGRATIONS, migrateBotItems } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import {
  botOfName,
  itemLinksByUid,
  namedItemLinks,
  parseItemLink
} from '../runtime/rpc/methods/bots-items-write-support'

const BACKEND: BotItemBotActor = { kind: 'bot', botId: 'backend', chatId: 'backend-home' }
const QA: BotItemBotActor = { kind: 'bot', botId: 'qa', chatId: 'qa-home' }

const BOTS = [
  makeTestBot({ id: 'backend', name: 'Team #1: API' }),
  makeTestBot({ id: 'qa', name: 'QA' })
]
const botOf = (name: string) => botOfName(name, BOTS[1]!, BOTS)

describe('item links', () => {
  const stores: BotItemsStore[] = []
  afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

  function add(store: BotItemsStore, actor: BotItemBotActor, title: string): string {
    return store.add(
      {
        ownerBotId: actor.botId,
        chatId: actor.chatId,
        source: { kind: 'home', title: null },
        title,
        status: 'working',
        links: []
      },
      actor
    ).uid
  }

  function remote(store: BotItemsStore): BotItemsRemote {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: itemLinksByUid reads only these.
    return {
      byNumber: async (n: number) => store.byNumber(n),
      get: async (uid: string) => store.get(uid)
    } as unknown as BotItemsRemote
  }

  it('keeps an older file’s links, and the triggers over them, through the step adding item links', () => {
    const opened = new SyncDatabase(':memory:')
    migrateBotItems(opened)
    // What main adds on open, beside the steps: the live-links table and every trigger.
    const onOpen = opened
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND (type = 'trigger' OR name LIKE 'active_%') ORDER BY type"
      )
      .all()
    opened.close()

    const db = new SyncDatabase(':memory:')
    migrateSqliteSchema(db, BOT_ITEMS_MIGRATIONS.slice(0, 8))
    onOpen.forEach(({ sql }) => db.exec(String(sql)))
    db.exec(`
      INSERT INTO items (uid, number, owner_bot_id, chat_id, source, title, status, version,
        last_event_id, last_activity_at, created_at, updated_at)
      VALUES ('u1', 7, 'qa', 'qa-home', '{"kind":"home"}', 'Old', 'working', 1, 1, 1, 1, 1);
      INSERT INTO item_links VALUES ('u1', 'automation', 'auto-1', 1)`)
    expect(() => db.exec(`INSERT INTO item_links VALUES ('u1', 'item', 'u2', 1)`)).toThrow()
    const triggers = () =>
      db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all()
    const before = triggers()
    expect(before.length).toBeGreaterThan(5)

    expect(migrateSqliteSchema(db, BOT_ITEMS_MIGRATIONS)).toBe('current')
    expect(triggers()).toEqual(before)
    const live = () =>
      db
        .prepare('SELECT ref FROM active_item_links ORDER BY ref')
        .all()
        .map((row) => row.ref)
    expect(live()).toEqual(['auto-1'])
    db.exec(`INSERT INTO item_links VALUES ('u1', 'item', 'u2', 1)`)
    expect(live()).toEqual(['auto-1', 'u2'])
    db.exec(`UPDATE items SET status = 'done'`)
    expect(live()).toEqual([])
    db.exec(`UPDATE items SET status = 'working'`)
    expect(live()).toEqual(['auto-1', 'u2'])
    // A build without the step still writes the file.
    expect(sqliteSchemaAccess(db, 8)).toBe('newer')
    db.close()
  })

  it('shows a teammate no linked item but those of the agent shared with them', () => {
    const linked = (botId: string) => ({
      kind: 'item' as const,
      ref: `${botId}-1`,
      item: {
        number: 1,
        owner: { botId, name: botId },
        title: 'Secret plan',
        status: 'done' as const
      }
    })
    const item = makeTestBotItem(4, { links: [linked('qa'), linked('backend')] })
    const share = { kind: 'bot-share' as const, botId: 'qa', accountId: 'acct-1' }
    expect(botItemsForClient([item], { callerScope: share })[0]!.links).toEqual([
      linked('qa'),
      { kind: 'item', ref: 'backend-1', item: null }
    ])
    expect(botItemsForClient([item], {})[0]!.links).toEqual(item.links)
  })

  it('answers a write with whose item each named link is, marking another bot’s', () => {
    const linked = (ref: string, botId: string, number: number) => ({
      kind: 'item' as const,
      ref,
      item: {
        number,
        owner: { botId, name: botId },
        title: `Item ${number}`,
        status: 'done' as const
      }
    })
    const item = makeTestBotItem(9, {
      links: [linked('u1', 'qa', 1), linked('u4', 'backend', 4), linked('u5', 'backend', 5)]
    })
    const named = [
      { kind: 'item' as const, ref: 'u1' },
      { kind: 'item' as const, ref: 'u4' }
    ]
    // Activity names a linked item as its link does, and keeps a ref it can't name.
    expect(botItemLinkedWords(['item:u4', 'item:gone', 'pr:a/b#1'], item.links)).toEqual([
      'backend #4',
      'item:gone',
      'pr:a/b#1'
    ])
    expect(namedItemLinks(item, named, 'qa')).toEqual([
      {
        ref: 'u1',
        number: 1,
        owner: { botId: 'qa', name: 'qa' },
        title: 'Item 1',
        anotherBot: false
      },
      {
        ref: 'u4',
        number: 4,
        owner: { botId: 'backend', name: 'backend' },
        title: 'Item 4',
        anotherBot: true
      }
    ])
  })

  it('stores another bot’s item by uid however it was named, never itself or one not there', async () => {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    const backend = add(store, BACKEND, 'Release API')
    const qa = add(store, QA, 'Verify the release')
    const number = store.get(backend)!.number
    const link = (ref: string) => itemLinksByUid(remote(store), [parseItemLink(ref)], botOf, qa)

    expect(await link(`item:${number}`)).toEqual([{ kind: 'item', ref: backend }])
    expect(await link(` item:${backend} `)).toEqual([{ kind: 'item', ref: backend }])
    await expect(link('item:999')).rejects.toThrow(/no such item/)
    await expect(link(`item:${qa}`)).rejects.toThrow(/can't link itself/)

    store.link(qa, await link(`item:${number}`), QA)
    expect(store.viewRows([qa]).linked).toEqual({
      [backend]: { number, ownerBotId: 'backend', title: 'Release API', status: 'working' }
    })
    // Backlinks: what `item list --link` lists, and whom a change to the target re-reads.
    const backlink = { kind: 'item' as const, ref: backend }
    const listed = store.list({ botId: 'qa', statuses: ['working'], link: backlink, limit: 10 })
    expect(listed.items.map((item) => item.uid)).toEqual([qa])
    const linkers = { linking: [{ uid: qa, ownerBotId: 'qa' }], more: false }
    expect(store.itemsLinkingItems({ uids: [backend] })).toEqual(linkers)
    expect(store.itemsLinkingItems({ botId: 'backend' })).toEqual(linkers)
  })

  it('links <bot>#<number> only when the item is that bot’s, whatever the name holds', async () => {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    const backend = add(store, BACKEND, 'Release API')
    const qa = add(store, QA, 'Verify the release')
    const n = store.get(backend)!.number
    const own = store.get(qa)!.number
    const link = (ref: string) => itemLinksByUid(remote(store), [parseItemLink(ref)], botOf)

    for (const ref of [`Team #1: API#${n}`, `team #1: api #${n}`, `bot:Team #1: API#${n}`]) {
      expect(await link(`item:${ref}`)).toEqual([{ kind: 'item', ref: backend }])
    }
    expect(await link(`item:me#${own}`)).toEqual([{ kind: 'item', ref: qa }])
    // How an item whose bot is gone shows: a number alone.
    expect(await link(`item:#${n}`)).toEqual([{ kind: 'item', ref: backend }])
    await expect(link(`item:QA#${n}`)).rejects.toThrow(/another bot's, not QA's/)
    await expect(link(`item:me#${n}`)).rejects.toThrow(/another bot's, not QA's/)
    await expect(link(`item:Nobody#${n}`)).rejects.toThrow(/no bot named Nobody/)
    await expect(link('item:QA#999')).rejects.toThrow(/no such item/)
  })

  it('reaches a client: its parse keeps the link, and an unreadable target as not found', () => {
    const item = {
      uid: 'qa-1',
      number: 19,
      owner: { botId: 'qa', name: 'QA' },
      title: 'Verify the release',
      description: null,
      doneMeans: null,
      status: 'working',
      chat: { id: 'qa-home', kind: 'home', title: null },
      madeBy: null,
      question: null,
      closeNote: null,
      wait: null,
      version: 1,
      lastEventId: 'e1',
      othersLastEventId: 'e0',
      snoozedUntil: null,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1,
      closedAt: null
    }
    const target = {
      number: 4,
      owner: { botId: 'backend', name: 'Backend' },
      title: 'Release API',
      status: 'done'
    }
    const parsed = BotItemSchema.parse({
      ...item,
      links: [
        { kind: 'item', ref: 'backend-4', item: target },
        { kind: 'item', ref: 'gone', item: { ...target, status: 'someday' } }
      ]
    })
    expect(parsed.links).toEqual([
      { kind: 'item', ref: 'backend-4', item: target },
      { kind: 'item', ref: 'gone', item: null }
    ])
  })
})
