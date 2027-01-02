import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { movedUploadIds } from '../../native-chat/agent-session-journal/forks/chat-move-paths'
import SyncDatabase from '../../sqlite/sync-database'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'
import { MovedItems } from './bot-moved-items'

const OWNER: BotItemOwnerActor = { kind: 'owner' }
const scout = (chatId: string): BotItemBotActor => ({ kind: 'bot', botId: 'scout', chatId })
const robin: BotItemBotActor = { kind: 'bot', botId: 'robin', chatId: 'robin-chat' }
const MOVE = { moveId: 'move-1', botId: 'scout' }
const IDS = { 'old-chat': 'new-chat', 'old-host': 'new-host' }
const HOME = '/old/bots/scout'
const ASK = { questions: [{ prompt: 'Merge?', options: [{ label: 'Yes' }, { label: 'No' }] }] }

describe('the items of a bot that moves', () => {
  const dirs: string[] = []
  const stores: BotItemsStore[] = []
  afterEach(() => {
    stores.splice(0).forEach((store) => store.dispose())
    dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  })

  /** A computer's items file, and a look into it. */
  function computer() {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-move-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    const store = BotItemsStore.open(path)
    stores.push(store)
    const rows = (sql: string) => {
      const db = new SyncDatabase(path)
      try {
        return db.prepare(sql).all()
      } finally {
        db.close()
      }
    }
    return { store, rows, path }
  }
  const add = (store: BotItemsStore, by: BotItemBotActor, title: string) =>
    store.add(
      {
        ownerBotId: by.botId,
        chatId: by.chatId,
        source: { kind: 'chat', title: null },
        title,
        status: 'working',
        links: [],
        ...(by === robin
          ? {}
          : {
              slackOrigin: {
                accountId: 'acct',
                hostId: 'old-host',
                botId: by.botId,
                rootChatId: by.chatId,
                source: 'slack',
                externalId: 'T1:C1:1.1:U1'
              } as const
            })
      },
      by,
      1000
    ).uid
  /** As sent: through JSON. */
  const sent = (from: BotItemsStore) =>
    MovedItems.parse(
      JSON.parse(JSON.stringify(from.readMovingItems('scout', ['/link/bots/scout', HOME])))
    )
  /** One question answered, one open, one item that waits. */
  function filled() {
    const old = computer()
    const { store } = old
    add(store, robin, 'Stays')
    const asks = add(store, scout('old-chat'), 'Asks')
    store.set(asks, { status: 'needs_you', ask: ASK }, scout('old-chat'), 2000)
    const first = store.get(asks)!.questionEvent!
    store.ownerComment(asks, 'Yes', OWNER, [], 2100, undefined, first)
    store.set(asks, { status: 'needs_you', ask: ASK }, scout('old-chat'), 2200)
    const open = store.get(asks)!.questionEvent!
    store.setSlackIntentCard(asks, open, JSON.stringify({ ref: 'r1', ask: open }))
    store.ackSlackIntent(asks, open, 1)
    const waits = add(store, scout('old-chat'), 'Waits')
    store.link(
      waits,
      [
        { kind: 'pr', ref: 'acme/app#1' },
        { kind: 'file', ref: `${HOME}/notes/plan.md` },
        { kind: 'file', ref: 'notes/plan.md' },
        { kind: 'file', ref: '/old/elsewhere.md' }
      ],
      scout('old-chat'),
      {},
      2300
    )
    const lastEventId = store.get(waits)!.lastEventId
    store.prWatchArm({
      botId: 'scout',
      prSubject: 'acme/app#1',
      itemUid: waits,
      chatId: 'old-chat',
      lastEventId,
      now: 2400
    })
    store.set(waits, { status: 'waiting', note: 'the release' }, scout('old-chat'), 2500)
    return { ...old, asks, waits }
  }

  it('keep what they are on a computer that has items of its own', async () => {
    const old = filled()
    const { store, rows } = computer()
    for (let n = 0; n < 4; n++) {
      add(store, robin, `Here ${n}`)
    }
    const before = Number(rows('SELECT MAX(id) AS id FROM item_events')[0].id)
    expect(store.takesMovedItems(sent(old.store))).toBe(true)
    const by = store.writeMovedItems(MOVE, sent(old.store), IDS)
    expect(by).toBe(6)

    for (const [n, uid] of [old.asks, old.waits].entries()) {
      const [there, here] = [old.store.get(uid)!, store.get(uid)!]
      const up = (id: number | null) => (id === null ? null : id + before)
      expect(here).toEqual({
        ...there,
        chatId: 'new-chat',
        number: 5 + n,
        questionEvent: up(there.questionEvent),
        waitEvent: up(there.waitEvent),
        lastEventId: up(there.lastEventId),
        ...('othersLastEventId' in there ? { othersLastEventId: expect.any(Number) } : {})
      })
      expect(store.events(uid, 0, 50).map(({ id, kind }) => [id, kind])).toEqual(
        old.store.events(uid, 0, 50).map(({ id, kind }) => [id + before, kind])
      )
    }
    // An answer names the question it answers, a pull request's watch what it has seen, a card its question.
    const answer = store.events(old.asks, 0, 50).find(({ data }) => data.answers)!
    const asked = store.events(old.asks, 0, 50).filter(({ data }) => data.ask)
    expect(answer.data.answers).toBe(`e${asked[0].id}`)
    const [was, watch] = [old.store, store].map((each) => each.prWatchByPr('acme/app#1')[0])
    expect(watch).toMatchObject({
      chatId: 'new-chat',
      ownerEventId: was.ownerEventId ? was.ownerEventId + before : 0,
      scannedEventId: was.scannedEventId + before
    })
    const openCard = () =>
      store.slackIntentsForItem(old.asks).find(({ state }) => state === 'open')!
    // Nobody here touches a card of another computer, and this one's bot isn't here yet.
    expect(openCard()).toMatchObject({ hostId: 'old-host', ackedRevision: 1 })
    store.openMovedCards('scout', 'new-host')
    const open = openCard()
    expect(open).toMatchObject({
      hostId: 'new-host',
      rootChatId: 'new-chat',
      desiredEvent: asked[1].id,
      ackedRevision: 0
    })
    expect(JSON.parse(open.card!)).toEqual({ ref: 'r1', ask: asked[1].id })
    expect(store.itemSlackOrigin(old.asks)).toMatchObject({ hostId: 'new-host' })
    expect(
      store
        .links(old.waits)
        .map(({ ref }) => ref)
        .sort()
    ).toEqual(['/old/elsewhere.md', 'acme/app#1', 'notes/plan.md'])
    expect(rows("SELECT title FROM items WHERE owner_bot_id = 'robin'")).toHaveLength(4)
    expect(rows('SELECT uid FROM items')).toHaveLength(6)

    // It goes on here as anywhere.
    store.ownerComment(old.asks, 'No', OWNER, [], 3000, undefined, open.desiredEvent)
    expect(store.get(old.asks)).toMatchObject({ questionEvent: null })
    const next = add(store, scout('new-chat'), 'Next')
    expect(store.get(next)!.number).toBe(7)
  })

  // It would go on with the work as soon as a stranger's item closes, or never.
  it('wait there for the same item, and for no other one that has its number', () => {
    const { store } = computer()
    const [first, others] = [add(store, scout('old-chat'), 'First'), add(store, robin, 'Other')]
    const waits = add(store, scout('old-chat'), 'Waits')
    const ofBoth = [first, others].map(
      (uid) => ({ kind: 'item', ref: String(store.get(uid)!.number) }) as const
    )
    store.link(waits, ofBoth, scout('old-chat'), {}, 2000)
    const there = computer()
    add(there.store, robin, 'Here')
    add(there.store, robin, 'Here too')
    there.store.writeMovedItems(MOVE, sent(store), IDS)
    const number = String(there.store.get(first)!.number)
    expect(number).not.toBe('1')
    expect(there.store.links(waits).map(({ ref }) => ref)).toEqual([number])
    const history = there.store.events(waits, 0, 50).flatMap(({ data }) => data.links ?? [])
    expect(history).toEqual([`item:${number}`])
  })

  it('are written once for one move, and not at all if one of them fails', () => {
    const old = filled()
    const { store, rows } = computer()
    add(store, robin, 'Here')
    const all = () =>
      ['items', 'item_events', 'item_links', 'bot_pr_watches', 'item_slack_intents'].map((table) =>
        rows(`SELECT * FROM ${table}`)
      )
    const before = all()
    const broken = sent(old.store)
    broken.rows.item_events.at(-1)!.kind = null
    expect(() => store.writeMovedItems(MOVE, broken, IDS)).toThrow()
    expect(all()).toEqual(before)

    const first = store.writeMovedItems(MOVE, sent(old.store), IDS)
    store.comment(old.asks, 'Since then', scout('new-chat'), [], 3000)
    const since = all()
    expect(store.writeMovedItems(MOVE, sent(old.store), IDS)).toEqual(first)
    expect(all()).toEqual(since)
  })

  it('replace what it left here when it comes back', () => {
    const old = filled()
    const there = computer()
    there.store.writeMovedItems(MOVE, sent(old.store), IDS)
    there.store.comment(old.waits, 'From there', scout('new-chat'), [], 3000)
    const back = { 'new-chat': 'old-chat', 'new-host': 'old-host' }
    old.store.writeMovedItems({ moveId: 'move-2', botId: 'scout' }, sent(there.store), back)
    expect(old.rows("SELECT uid FROM items WHERE owner_bot_id = 'scout'")).toHaveLength(2)
    const events = old.store.events(old.waits, 0, 50)
    expect(events.at(-1)!.data.text).toBe('From there')
    expect(events.filter(({ kind }) => kind === 'made')).toHaveLength(1)
    expect(old.store.links(old.waits)).toHaveLength(3)
    expect(old.store.prWatchByPr('acme/app#1')).toHaveLength(1)
  })

  // Else the owner or the bot itself opens, or closes, another bot's item.
  it('are still named by the numbers they had, in words that stay as they were', () => {
    const { store } = computer()
    const [first, , third] = [
      add(store, scout('old-chat'), 'First'),
      add(store, robin, 'Another'),
      add(store, scout('old-chat'), 'Third')
    ]
    const words = 'See [first](item:1), `[code](item:1)`, [another](item:2 "why")'
    store.comment(third, words, scout('old-chat'), [], 2000)
    const prompt = 'Merge [PR](item:1)?'
    const ask = { context: 'About [another](item:2)', questions: [{ prompt, options: [] }] }
    store.set(third, { status: 'needs_you', ask }, scout('old-chat'), 2000)
    const there = computer()
    const here = add(there.store, robin, 'Here')
    expect(there.store.byNumber(1, 'scout')?.uid).toBe(here)
    there.store.writeMovedItems(MOVE, sent(store), IDS)
    const said = (of: BotItemsStore) =>
      of.events(third, 0, 50).map(({ data }) => [data.text, data.ask])
    expect(said(there.store)).toEqual(said(store))
    const at = (of: BotItemsStore, n: number, by?: string) => of.byNumber(n, by)?.uid
    expect([first, third].map((uid) => there.store.get(uid)!.number)).toEqual([4, 3])
    expect([1, 2, 3, 4].map((n) => at(there.store, n, 'scout'))).toEqual([
      first,
      undefined,
      third,
      first
    ])
    // Whoever else says 1, or doesn't say who asks, means the one that has it here.
    expect([at(there.store, 1, 'robin'), at(there.store, 1)]).toEqual([here, here])
    const shown = there.store.ownerShowRows({
      ref: '1',
      saidBy: 'scout',
      newest: true,
      before: 0,
      after: 0,
      limit: 5,
      recentLimit: 5,
      viewer: 'owner',
      eventsOnly: true
    })
    expect(shown.record.uid).toBe(first)

    // Once more, without the item it gave away there: its number is nobody else's.
    there.store.reassign(third, { kind: 'bot', botId: 'robin', name: 'Robin' }, OWNER)
    const last = computer()
    const others = Array.from({ length: 5 }, (_, n) => add(last.store, robin, `There ${n}`))
    last.store.writeMovedItems({ moveId: 'move-2', botId: 'scout' }, sent(there.store), {})
    expect([1, 3, 4, 5, 6].map((n) => at(last.store, n, 'scout'))).toEqual([
      first,
      undefined,
      first,
      others[4],
      first
    ])
  })

  it('keep clear of the items it gave away before, and have their old numbers again once back', () => {
    const { store } = computer()
    const items = ['First', 'Given', 'Third', 'Given too'].map((title) =>
      add(store, scout('old-chat'), title)
    )
    const toRobin = { kind: 'bot', botId: 'robin', name: 'Robin' } as const
    for (const given of [items[1]!, items[3]!]) {
      store.reassign(given, toRobin, OWNER)
    }
    // One that Robin made, and that was Scout's for a while.
    const lent = add(store, robin, 'Lent')
    store.reassign(lent, { kind: 'bot', botId: 'scout', name: 'Scout' }, OWNER)
    store.reassign(lent, toRobin, OWNER)
    const there = computer()
    add(there.store, robin, 'Here')
    add(there.store, robin, 'Here too')
    there.store.writeMovedItems(MOVE, sent(store), IDS)
    add(there.store, robin, 'Fifth there')
    // 4 is the first one's number here, which comes before what 4 was there.
    expect([1, 2, 3, 4, 5].map((n) => there.store.byNumber(n, 'scout')?.uid)).toEqual([
      items[0],
      undefined,
      items[2],
      items[0],
      undefined
    ])
    store.writeMovedItems({ moveId: 'move-2', botId: 'scout' }, sent(there.store), {})
    expect(items.map((uid) => store.get(uid)!.number)).toEqual([1, 2, 3, 4])
    // 4 is still what Scout last called the first one, also on the next computer.
    const last = computer()
    last.store.writeMovedItems({ moveId: 'move-3', botId: 'scout' }, sent(store), {})
    for (const on of [store, last.store]) {
      expect(on.byNumber(4, 'scout')?.uid).toBe(items[0])
    }
  })

  it('leave the file of a newer Orca as it is', () => {
    const { store, path, rows } = computer()
    add(store, robin, 'Here')
    const reader = BotItemsStore.openReadOnly(path)!
    stores.push(reader)
    expect(reader.movedItemIds('move-1')).toBeNull()
    expect(store.movedItemIds('move-1')).toBeNull()
    expect(rows("SELECT name FROM sqlite_master WHERE name = 'item_moves'")).toEqual([])
  })

  it('name the files in their comments where they lie here, also when a name has a space', () => {
    const upload = '10000000-0000-0000-0000-000000000001'
    const from = { root: '/old/agent-session-attachments', windows: false }
    const to = { root: 'C:\\new data\\agent-session-attachments', windows: true }
    const { store } = computer()
    const uid = add(store, scout('old-chat'), 'Look')
    const path = `${from.root}/${upload}/a b.png`
    store.ownerComment(uid, `"${path}"`, OWNER, [{ path, name: 'a b.png', bytes: 6 }], 2000)
    const ask = { context: `Look at "${path}"`, questions: [{ prompt: `"${path}"?`, options: [] }] }
    store.set(uid, { status: 'needs_you', ask }, scout('old-chat'), 2500)
    // As long as one may be: with the longer path of here the question would lose its buttons.
    const long = add(store, scout('old-chat'), 'Choose')
    const label = `"${path}"`.padStart(150, 'x')
    const questions = [{ prompt: `"${path}"?`, options: [{ label }, { label: 'No' }] }]
    store.set(long, { status: 'needs_you', ask: { ...ask, questions } }, scout('old-chat'), 2500)
    store.ownerComment(long, `"${path}"?\nNo`, OWNER, [{ path, name: 'a b.png', bytes: 6 }], 2600)
    expect(store.botCommentUploads('scout', from.root)).toEqual([upload])
    expect(store.botCommentUploads('robin', from.root)).toEqual([])
    const there = computer()
    const files = { from: { ...from, names: { [upload]: ['a b.png'] } }, to }
    there.store.writeMovedItems(MOVE, sent(store), IDS, files)
    const id = movedUploadIds('move-1', [upload]).get(upload)
    const here = `${to.root}\\${id}\\a b.png`
    const said = there.store.events(uid, 0, 50).find(({ kind }) => kind === 'commented')!
    expect(said.data).toMatchObject({ text: `"${here}"`, images: [{ path: here }] })
    const asked = there.store.events(uid, 0, 50).find(({ data }) => data.ask)!
    expect(asked.data.ask).toMatchObject({
      context: `Look at "${here}"`,
      questions: [{ prompt: `"${here}"?` }]
    })
    // Its words stay as they were, all of them: an answer that quotes its question is found by that.
    const chosen = there.store.events(long, 0, 50)
    expect(chosen.find(({ data }) => data.ask)!.data.ask).toMatchObject({ ...ask, questions })
    expect(chosen.find(({ data }) => data.images)!.data).toMatchObject({
      text: `"${path}"?\nNo`,
      images: [{ path: here }]
    })
    expect(there.store.movedItemIds('move-1')).toEqual({
      ids: IDS,
      numbers: { 1: 1, 2: 2 },
      events: expect.any(Number)
    })
    expect(there.store.movedItemIds('move-2')).toBeNull()
  })

  it('ask nothing again that was asked and answered where it was', () => {
    const old = filled()
    const { store, path } = computer()
    store.writeMovedItems(MOVE, sent(old.store), IDS)
    const planned = () =>
      store.slackIntentsForItem(old.asks).map(({ cycle, state }) => [cycle, state])
    const before = planned()
    store.reconcileSlackIntents(4000)
    expect(planned()).toEqual(before)
    const again = BotItemsStore.open(path)
    stores.push(again)
    again.reconcileSlackIntents(5000)
    expect(planned()).toEqual(before)
  })

  it.each(['the one that moves', 'one that is here'])(
    'get a card for a question an older Orca wrote without one: %s',
    (whose) => {
      const [old, here] = [computer(), computer()]
      const moves = whose === 'the one that moves'
      const by = moves ? scout('old-chat') : ({ ...scout('here'), botId: 'mira' } as const)
      const { store, path } = moves ? old : here
      const asks = add(store, by, 'Asked')
      store.set(asks, { status: 'needs_you', ask: ASK }, by, 2000)
      const db = new SyncDatabase(path)
      try {
        db.exec(`DELETE FROM item_slack_intents WHERE item_uid != '';
          UPDATE item_slack_intents SET desired_event = 1`)
      } finally {
        db.close()
      }
      here.store.writeMovedItems(MOVE, sent(old.store), IDS)
      expect(here.store.slackIntentsForItem(asks)).toMatchObject([{ state: 'open' }])
    }
  )

  it('are refused before the move when a newer Orca wrote them', () => {
    const { store } = filled()
    const here = computer().store
    expect(here.takesMovedItems({ ...sent(store), version: 999 })).toBe(false)
    const wider = sent(store)
    wider.rows.items[0].later = 1
    expect(here.takesMovedItems(wider)).toBe(false)
  })
})
