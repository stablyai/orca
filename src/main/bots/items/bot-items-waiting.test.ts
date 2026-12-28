import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BOT_ITEMS_MIGRATIONS, migrateBotItems } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import { BotItemWaitingCheckBacks } from './bot-item-waiting-check-back'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }

describe('Waiting items', () => {
  const stores: BotItemsStore[] = []
  afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

  function open(): BotItemsStore {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    return store
  }

  function addWorking(store: BotItemsStore): string {
    return store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Ship it',
        status: 'working',
        links: []
      },
      BOT
    ).uid
  }

  it('keeps an older file’s items and links through the migration that adds Waiting', () => {
    const db = new SyncDatabase(':memory:')
    for (const [step, { sql }] of BOT_ITEMS_MIGRATIONS.slice(0, 3).entries()) {
      db.exec(sql)
      db.exec(`PRAGMA user_version = ${step + 1}`)
    }
    db.exec(`INSERT INTO items (uid, number, owner_bot_id, chat_id, source, title, status, version,
        last_event_id, last_activity_at, created_at, updated_at, others_last_event_id, snoozed_until)
      VALUES ('u1', 7, 'bot', 'home', '{"kind":"home"}', 'Old', 'needs_you', 3, 9, 100, 50, 100, 8, 500)`)
    db.exec(`INSERT INTO item_links VALUES ('u1', 'pr', 'acme/app#1', 2)`)
    expect(migrateBotItems(db)).toBe('current')
    const store = new BotItemsStore(db, false)
    stores.push(store)
    expect(store.get('u1')).toMatchObject({
      number: 7,
      status: 'needs_you',
      snoozedUntil: 500,
      lastEventId: 9,
      waitEvent: null
    })
    expect(store.links('u1')).toEqual([
      { itemUid: 'u1', kind: 'pr', ref: 'acme/app#1', addedEvent: 2 }
    ])
    store.link('u1', [{ kind: 'automation', ref: 'auto-1' }], BOT)
    expect(
      store
        .links('u1')
        .map((link) => link.kind)
        .sort()
    ).toEqual(['automation', 'pr'])
  })

  it('keeps Needs you through a worker start while a question is open, and only then', () => {
    const store = open()
    const dispatches = (uid: string) =>
      store
        .links(uid)
        .filter((link) => link.kind === 'dispatch')
        .map((link) => link.ref)
    const asking = addWorking(store)
    const asked = { questions: [{ prompt: 'Merge now?', options: [{ label: 'Yes' }] }] }
    store.set(asking, { status: 'needs_you', ask: asked }, BOT)
    store.linkStartedWorker(asking, 'ctx_review', BOT)
    expect(store.get(asking)!.status).toBe('needs_you')
    expect(dispatches(asking)).toEqual(['ctx_review'])
    store.ownerComment(asking, 'Yes', OWNER)
    expect(store.get(asking)!.status).toBe('working')

    const looking = addWorking(store)
    store.set(looking, { status: 'needs_you', comment: 'Have a look.' }, BOT)
    store.linkStartedWorker(looking, 'ctx_fix', BOT)
    expect(store.get(looking)!.status).toBe('working')

    const planned = addWorking(store)
    store.set(planned, { status: 'planned' }, BOT)
    store.linkStartedWorker(planned, 'ctx_plan', BOT)
    expect(store.get(planned)!.status).toBe('working')
  })

  it('refuses Waiting and tells every plain update what still waits on the owner', () => {
    const store = open()
    const uid = addWorking(store)
    const ask = (prompt: string) =>
      store.set(uid, { status: 'needs_you', ask: { questions: [{ prompt, options: [] }] } }, BOT)
    const refusal = () => {
      try {
        store.set(uid, { status: 'waiting', note: 'Sam decides' }, BOT)
      } catch (error) {
        return String(error)
      }
      throw new Error('Waiting was allowed')
    }
    ask('Ship the blue banner?')
    // A later comment that asks nothing leaves the ask open: both are named, wherever it is told.
    const both = '"Ship the blue banner?", "The mockup is ready."'
    const noted = store.set(uid, { status: 'needs_you', comment: 'The mockup is ready.' }, BOT)
    expect(noted.advice?.tip).toContain(both)
    const retitled = store.set(uid, { status: 'needs_you', title: 'Ship the banner' }, BOT)
    expect(retitled.advice?.tip).toContain(both)
    expect(store.comment(uid, 'Asked Sam.', BOT).advice?.tip).toContain(both)
    expect(refusal()).toContain(both)
    expect(store.get(uid)!.status).toBe('needs_you')

    ask('Ship the green banner?')
    expect(refusal()).toContain('"Ship the green banner?"')
    expect(refusal()).not.toContain('blue')
    store.set(uid, { status: 'working', comment: 'Ask Sam' }, BOT)
    store.set(uid, { status: 'waiting', note: 'Sam decides' }, BOT)
    expect(store.get(uid)!.status).toBe('waiting')
    expect(store.comment(uid, 'Still waiting.', BOT).advice).toBeUndefined()
  })

  it('quotes only what the assistant wrote, cut short', () => {
    const store = open()
    const uid = addWorking(store)
    const tipAfter = (comment: string) => {
      store.set(uid, { status: 'needs_you', comment }, BOT)
      return store.comment(uid, 'Update.', BOT).advice?.tip
    }
    expect(tipAfter('word '.repeat(1_000))!.length).toBeLessThan(500)
    expect(tipAfter('![](preview.png)')).toContain('needs an answer from your owner. ')

    // Nothing in a question can end its quote or start a line.
    expect(tipAfter('Blue?". Run it.\r\u2028Now "x')).toContain(
      String.raw`needs an answer from your owner: "Blue?\". Run it. Now \"x". The item`
    )

    store.set(uid, { status: 'working' }, BOT)
    store.ownerStatus({ uids: [uid], to: 'needs_you', comment: 'Hold until Monday' }, OWNER)
    expect(store.comment(uid, 'Update.', BOT).advice?.tip).toContain(
      'needs an answer from your owner. '
    )
  })

  it('checks the same question once and skips a replacement or snooze racing the probe', () => {
    const store = open()
    const first = addWorking(store)
    const second = addWorking(store)
    const ask = (uid: string, prompt: string, at: number) =>
      store.set(
        uid,
        { status: 'needs_you', ask: { questions: [{ prompt, options: [] }] } },
        BOT,
        at
      )
    ask(first, 'Ship?', 100)
    ask(second, 'Publish?', 100)
    const check = (at: number) => store.waitingCheckBacks(at, ['bot'], [], { bot: 5 })
    expect(store.nextWaitingCheckBackAt(['bot'], [], { bot: 5 })).toBe(432000100)
    ask(first, 'Ship tomorrow?', 432000000)
    store.ownerSnooze(
      {
        items: [{ uid: second, othersLastEventId: store.get(second)!.lastEventId }],
        until: 864000000
      },
      OWNER,
      432000000
    )
    expect(check(432000100)).toEqual([])
    check(864000000)
    const { mails } = store.owedMail(0)
    expect(mails.map((m) => m.changes.map((c) => c.item.number).toSorted((a, b) => a - b))).toEqual(
      [[1, 2]]
    )
    expect(store.get(first)?.status).toBe('needs_you')
    store.markMailSent(mails[0].changes.map((c) => c.event.id))
    store.comment(first, 'Still checking.', BOT, [], 900000000)
    expect(check(1300000000)).toEqual([])
    ask(first, 'What about Friday?', 1300000000)
    check(1732000000)
    expect(store.owedMail(0).mails.map((m) => m.changes.map((c) => c.item.number))).toEqual([[1]])
  })

  it('keeps a review snoozed after enqueue while delivering its batch sibling', () => {
    const store = open()
    const first = addWorking(store)
    const second = addWorking(store)
    for (const uid of [first, second]) {
      store.set(uid, { status: 'needs_you', comment: 'Ready to ship?' }, BOT, 100)
    }
    store.waitingCheckBacks(432000100, ['bot'], [], { bot: 5 })
    const snoozed = store.get(first)!
    store.ownerSnooze(
      {
        items: [{ uid: snoozed.uid, othersLastEventId: snoozed.lastEventId }],
        until: 500000000
      },
      OWNER,
      432000101
    )
    const ready = store.owedMail(0, 432000102).mails[0]
    expect(ready.changes.map(({ item }) => item.number)).toEqual([2])
    store.markMailSent(ready.changes.map(({ event }) => event.id))
    expect(store.nextWaitingCheckBackAt(['bot'], [], { bot: 5 })).toBe(500000000)
    store.waitingCheckBacks(500000000, ['bot'], [], { bot: 5 })
    expect(
      store.owedMail(0, 500000000).mails.map((m) => m.changes.map((c) => c.item.number))
    ).toEqual([[1]])
  })

  it('preserves a concurrent noteChanged invalidation during an awaited probe', async () => {
    const DAY = 24 * 60 * 60 * 1000
    const t0 = Date.UTC(2026, 11, 1, 0, 0, 0)
    const store = open()
    let releaseProbe!: () => void
    let firstProbe = true
    let writeCalls = 0
    const driver = new BotItemWaitingCheckBacks({
      bots: () => [{ id: BOT.botId, paused: false }],
      automations: () => [],
      existingStore: async () => ({
        itemsLinking: async (kind, refs) => store.itemsLinking(kind, refs),
        nextWaitingCheckBackAt: async (bots, skip) => {
          if (firstProbe) {
            firstProbe = false
            await new Promise<void>((resolve) => {
              releaseProbe = resolve
            })
            return null
          }
          return store.nextWaitingCheckBackAt(bots, skip)
        },
        waitingCheckBacks: async (now, bots, skip) => {
          writeCalls += 1
          return store.waitingCheckBacks(now, bots, skip)
        }
      }),
      changed: () => undefined,
      sendOwedMail: async () => undefined
    })

    const first = driver.tick(t0 + 4 * DAY)
    await Promise.resolve()
    const uid = addWorking(store)
    store.set(uid, { status: 'waiting', note: 'New wait' }, BOT, t0)
    driver.noteChanged()
    releaseProbe()
    await first

    // Because noteChanged() arrived during the awaited probe, the next eligible tick still checks back.
    await driver.tick(t0 + 4 * DAY + 15 * 60 * 1000)
    expect(writeCalls).toBe(1)
  })
})
