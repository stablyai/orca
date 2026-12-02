// Searching items and their comments: CJK by substring through the trigram index, and the scan that answers
// the one- and two-character queries trigram can't, over an index kept in step with every write.
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { BOT_ITEM_OPEN_STATUSES, BOT_ITEM_STATUSES } from '../../shared/bots/bot-items'
import { parseSearchCursor } from '../runtime/rpc/methods/bots-items-write-support'
import { BOT_ITEMS_MIGRATIONS, migrateBotItems } from './bot-items-schema'
import type { BotItemBotActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'
import {
  ITEM_SEARCH_RULES,
  ensureItemSearchIndex,
  itemSearchIntact
} from './bot-items-search-schema'
import {
  itemSearchCursor,
  itemSearchExpression,
  itemSearchSnippet,
  rankItemSearchDocs,
  type ItemSearchCursor
} from './bot-items-search'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }

describe('item search', () => {
  const stores: BotItemsStore[] = []
  afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

  function open(): BotItemsStore {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    return store
  }

  /** A store on a database the test also holds, to write rows the way another build would. */
  function openOn(db: SyncDatabase): BotItemsStore {
    if (migrateBotItems(db) !== 'current') {
      throw new Error('a test file must be one this build writes')
    }
    const store = new BotItemsStore(db, false)
    stores.push(store)
    return store
  }

  function addItem(
    store: BotItemsStore,
    title: string,
    extra: { chatId?: string; description?: string; doneMeans?: string } = {}
  ): string {
    return store.add(
      {
        ownerBotId: BOT.botId,
        chatId: extra.chatId ?? BOT.chatId,
        source: { kind: 'home', title: null },
        title,
        ...(extra.description === undefined ? {} : { description: extra.description }),
        ...(extra.doneMeans === undefined ? {} : { doneMeans: extra.doneMeans }),
        status: 'working',
        links: []
      },
      BOT
    ).uid
  }

  function find(
    store: BotItemsStore,
    query: string,
    extra: {
      statuses?: readonly (typeof BOT_ITEM_STATUSES)[number][]
      chatIds?: readonly string[]
      link?: { kind: 'pr'; ref: string }
      limit?: number
      cursor?: ItemSearchCursor
      itemsOnly?: boolean
    } = {}
  ) {
    return store.search({
      botId: BOT.botId,
      query,
      statuses: extra.statuses ?? BOT_ITEM_OPEN_STATUSES,
      limit: extra.limit ?? 20,
      ...(extra.chatIds ? { chatIds: extra.chatIds } : {}),
      ...(extra.link ? { link: extra.link } : {}),
      ...(extra.cursor ? { cursor: extra.cursor } : {}),
      ...(extra.itemsOnly ? { itemsOnly: true } : {})
    })
  }

  it('finds an item by a CJK substring of its title, three characters or two', () => {
    const store = open()
    const target = addItem(store, 'Ocean: 资产审核队列 + 六类资产统一 git 托管')
    addItem(store, '登录鉴权流程')

    // trigram: the index answers a three-character phrase with a real score.
    expect(find(store, '审核队').items.map((item) => item.uid)).toEqual([target])
    expect(find(store, '审核队列').items.map((item) => item.uid)).toEqual([target])
    expect(find(store, '审核队').matches[0]!.score).toBeGreaterThan(0)

    // Two characters make no trigram: the scan answers, and its score is the flat one.
    expect(find(store, '审核').items.map((item) => item.uid)).toEqual([target])
    expect(find(store, '审核').matches[0]!.score).toBe(0)
  })

  it('finds a CJK substring inside a comment and shows it in the snippet', () => {
    const store = open()
    const uid = addItem(store, 'Deploy the thing')
    store.comment(uid, '把 meta-data/flow.json 放进审核队列再发布', BOT)

    const found = find(store, '审核队')
    expect(found.items.map((item) => item.number)).toEqual([1])
    expect(found.matches[0]!.events).toHaveLength(1)
    expect(found.matches[0]!.events[0]).toMatchObject({ kind: 'commented' })
    expect(found.matches[0]!.events[0]!.snippet).toContain('【审核队】')
  })

  it('searches an item’s description and done-means, not only its title', () => {
    const store = open()
    addItem(store, 'Deploy', { description: '含审核队列的说明' })
    addItem(store, 'Other', { doneMeans: '验收：审核队列通过' })
    expect(
      find(store, '审核队')
        .items.map((item) => item.number)
        .sort()
    ).toEqual([1, 2])
    expect(find(store, '验收').items.map((item) => item.number)).toEqual([2])
  })

  it('finds identifiers and an English phrase as written', () => {
    const store = open()
    const uid = addItem(store, 'Review rpc-model-options.ts for PR #127')
    store.comment(uid, 'dispatch ctx_c7705cff3f0e finished', BOT)

    expect(find(store, 'PR #127').items).toHaveLength(1)
    expect(find(store, 'pr #127').items).toHaveLength(1)
    expect(find(store, 'rpc-model-options.ts').items).toHaveLength(1)
    expect(find(store, 'ctx_c7705cff3f0e').matches[0]!.events).toHaveLength(1)
    // A substring either side of an identifier still matches: that is what a search over a ledger wants.
    expect(find(store, 'ctx_c7705cff3f0', { limit: 5 }).items).toHaveLength(1)
    expect(find(store, 'ctx_c7705cff3f1', { limit: 5 }).items).toHaveLength(0)
  })

  it('takes punctuation and quotes as written rather than as FTS syntax', () => {
    const store = open()
    const uid = addItem(store, 'A "quoted" title with * and NEAR')
    store.comment(uid, '路径 a/b 与 C:\\tmp 都算', BOT)

    for (const query of ['"', 'a"b', '/', '\\', '*', 'NEAR', 'a AND b', '中文标点，。！', '(x']) {
      expect(() => find(store, query)).not.toThrow()
    }
    expect(find(store, 'a/b').items).toHaveLength(1)
    expect(find(store, '"quoted"').items).toHaveLength(1)
    expect(find(store, '')).toMatchObject({ items: [], matches: [], more: false })
    expect(find(store, '   ')).toMatchObject({ items: [], matches: [], more: false })
    expect(() => find(store, 'x'.repeat(201))).toThrow(/200 characters/)
  })

  it('lists the items alone with itemsOnly, and the comments that matched without it', () => {
    const store = open()
    const uid = addItem(store, 'Deploy')
    store.comment(uid, '审核队列 waiting', BOT)
    store.comment(uid, '审核队列 again', BOT)

    expect(find(store, '审核队').matches[0]!.events).toHaveLength(2)
    const alone = find(store, '审核队', { itemsOnly: true })
    expect(alone.items.map((item) => item.number)).toEqual([1])
    expect(alone.matches[0]!.events).toEqual([])
  })

  it('keeps to open items by default and takes closed ones with --all', () => {
    const store = open()
    addItem(store, '审核队列 open')
    const closed = addItem(store, '审核队列 done')
    store.close(closed, 'done', undefined, BOT)

    expect(find(store, '审核队').items.map((item) => item.number)).toEqual([1])
    expect(
      find(store, '审核队', { statuses: BOT_ITEM_STATUSES })
        .items.map((item) => item.number)
        .sort()
    ).toEqual([1, 2])
  })

  it('filters by the item’s chat and by what it links', () => {
    const store = open()
    addItem(store, '审核队列 here')
    const elsewhere = addItem(store, '审核队列 elsewhere', { chatId: 'other' })
    const linked = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: '审核队列 linked',
        status: 'working',
        links: [{ kind: 'pr', ref: 'acme/app#1' }]
      },
      BOT
    ).uid

    expect(find(store, '审核队', { chatIds: ['other'] }).items.map((item) => item.uid)).toEqual([
      elsewhere
    ])
    expect(
      find(store, '审核队', { link: { kind: 'pr', ref: 'acme/app#1' } }).items.map(
        (item) => item.uid
      )
    ).toEqual([linked])
  })

  it('pages a search without repeating or skipping an item', () => {
    const store = open()
    for (const index of [1, 2, 3, 4, 5]) {
      addItem(store, `审核队列 ${index}`)
    }
    const seen: number[] = []
    let cursor: ItemSearchCursor | undefined
    for (let page = 0; page < 5; page++) {
      const found = find(store, '审核队', { limit: 2, ...(cursor ? { cursor } : {}) })
      seen.push(...found.items.map((item) => item.number))
      if (!found.more) {
        break
      }
      cursor = { score: found.matches.at(-1)!.score, number: found.items.at(-1)!.number }
    }
    expect(seen).toHaveLength(5)
    expect(new Set(seen).size).toBe(5)
  })

  it('reindexes an item an edit renamed and a comment an edit rewrote', () => {
    const db = new SyncDatabase(':memory:')
    const store = openOn(db)
    const uid = addItem(store, '审核队列 old title')
    store.comment(uid, '最初的说法', BOT)
    expect(find(store, '审核队').items).toHaveLength(1)

    store.set(uid, { title: 'Deploy pipeline' }, BOT)
    expect(find(store, '审核队').items).toHaveLength(0)
    expect(find(store, 'Deploy pipeline').items).toHaveLength(1)

    // Another build's writer goes straight at the row: the trigger keeps the index with it.
    db.exec(
      `UPDATE item_events SET data = '{"text":"后来的说法 pangolin"}' WHERE item_uid = '${uid}'`
    )
    expect(find(store, '最初的说法').items).toHaveLength(0)
    expect(find(store, 'pangolin').items).toHaveLength(1)
    db.exec(`DELETE FROM item_events WHERE item_uid = '${uid}'`)
    expect(find(store, 'pangolin').items).toHaveLength(0)
  })

  it('indexes the items and comments an older file already had', () => {
    const db = new SyncDatabase(':memory:')
    for (const [step, { sql }] of BOT_ITEMS_MIGRATIONS.slice(0, 4).entries()) {
      db.exec(sql)
      db.exec(`PRAGMA user_version = ${step + 1}`)
    }
    db.exec(`INSERT INTO items (uid, number, owner_bot_id, chat_id, source, title, status, version,
        last_event_id, last_activity_at, created_at, updated_at, others_last_event_id, snoozed_until)
      VALUES ('u1', 5, 'bot', 'home', '{"kind":"home"}', '资产审核队列', 'working', 3, 9, 100, 50, 100, 0, NULL)`)
    db.exec(`INSERT INTO item_events (item_uid, kind, actor, data, action, created_at)
      VALUES ('u1', 'commented', '{"kind":"owner"}', '{"text":"评论里也提到审核队"}', 9, 90)`)

    const store = openOn(db)
    expect(db.pragma('user_version', { simple: true })).toBe(BOT_ITEMS_MIGRATIONS.length)
    expect(db.prepare("SELECT value FROM item_search_meta WHERE key = 'rules'").get()?.value).toBe(
      String(ITEM_SEARCH_RULES)
    )
    const found = find(store, '审核队')
    expect(found.items.map((item) => item.number)).toEqual([5])
    expect(found.matches[0]!.events).toHaveLength(1)

    const before = db.prepare('SELECT count(*) AS n FROM item_search').get()?.n
    expect(ensureItemSearchIndex(db)).toBe(true)
    expect(db.prepare('SELECT count(*) AS n FROM item_search').get()?.n).toBe(before)
  })

  it('rebuilds the index when a table copy left its triggers behind', () => {
    const db = new SyncDatabase(':memory:')
    const store = openOn(db)
    const uid = addItem(store, 'Deploy')
    store.comment(uid, '审核队列 here', BOT)

    // A migration that copies items or item_events takes the triggers with them, and later writes go
    // unindexed until the next open — or the next search — notices.
    db.exec('DROP TRIGGER trg_item_search_event_insert; DROP TRIGGER trg_item_search_event_update;')
    db.exec(`UPDATE item_events SET data = '{"text":"renamed zebra"}' WHERE item_uid = '${uid}'`)
    expect(itemSearchIntact(db)).toBe(false)
    expect(
      db
        .prepare('SELECT count(*) AS n FROM item_search WHERE instr(lower(body), ?) > 0')
        .get('zebra')?.n
    ).toBe(0)

    expect(find(store, 'zebra').items).toHaveLength(1)
    expect(itemSearchIntact(db)).toBe(true)
    expect(find(store, '审核队').items).toHaveLength(0)

    // It survives a reopen, so the repair is on disk and not only in this store's head.
    expect(ensureItemSearchIndex(db)).toBe(true)
    expect(itemSearchIntact(db)).toBe(true)
  })

  it('keeps the index consistent with the rows it mirrors', () => {
    const db = new SyncDatabase(':memory:')
    const store = openOn(db)
    for (const title of ['审核队列 one', 'Deploy two', '审核队列 three']) {
      const uid = addItem(store, title)
      store.comment(uid, `评论 ${title}`, BOT)
      store.close(uid, 'done', 'closing', BOT)
    }
    expect(() =>
      db.exec("INSERT INTO item_search(item_search) VALUES('integrity-check')")
    ).not.toThrow()
    expect(
      db
        .prepare(
          'SELECT count(*) AS n FROM item_search WHERE item_uid NOT IN (SELECT uid FROM items)'
        )
        .get()?.n
    ).toBe(0)
  })
})

describe('item search’s pure parts', () => {
  it('quotes the whole query so FTS syntax stays a literal', () => {
    expect(itemSearchExpression('PR #127')).toBe('"PR #127"')
    expect(itemSearchExpression('say "hi"')).toBe('"say ""hi"""')
    expect(itemSearchExpression('a*')).toBe('"a*"')
  })

  it('cuts a snippet around the match and says where the text was cut', () => {
    const body = `${'前言 '.repeat(20)}资产审核队列${'后记 '.repeat(20)}`
    const snippet = itemSearchSnippet(body, '审核队')
    expect(snippet).toContain('【审核队】')
    expect(snippet.startsWith('…')).toBe(true)
    expect(snippet.endsWith('…')).toBe(true)
    expect(itemSearchSnippet('审核队列', '审核队')).toBe('【审核队】列')
  })

  it('ranks one row per item, best score first and the newer number as the tiebreak', () => {
    const { ranked, more } = rankItemSearchDocs(
      [
        { uid: 'a', number: 1, event: null, score: 5 },
        { uid: 'a', number: 1, event: 7, score: 9 },
        { uid: 'a', number: 1, event: 8, score: 1 },
        { uid: 'b', number: 2, event: null, score: 5 },
        { uid: 'c', number: 3, event: null, score: 1 }
      ],
      { limit: 2, hitEvents: 1 }
    )
    expect(ranked.map((item) => item.uid)).toEqual(['a', 'b'])
    expect(ranked[0]).toMatchObject({ score: 9, events: [{ event: 7, score: 9 }] })
    expect(more).toBe(true)
  })

  it('takes back the cursor it prints, and refuses a list’s', () => {
    expect(itemSearchCursor({ score: 12, number: 7 })).toBe('s12:7')
    expect(parseSearchCursor('s12:7')).toEqual({ score: 12, number: 7 })
    expect(() => parseSearchCursor('12:7')).toThrow(/not one this search printed/)
  })
})
