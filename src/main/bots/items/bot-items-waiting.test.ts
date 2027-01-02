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

  it('ends a wait for another item once it closes, telling only a chat that did not close it', () => {
    const store = open()
    const waitFor = (uid: string, on: string) => {
      store.set(uid, { status: 'waiting', note: 'the other one' }, BOT)
      store.link(uid, [{ kind: 'item', ref: String(store.get(on)?.number) }], BOT)
    }
    const stands = (uid: string) =>
      !store
        .stopped({
          botId: 'bot',
          chatIds: ['home'],
          said: [],
          again: [],
          live: [],
          now: 0,
          limit: 9
        })
        .some(({ item }) => item.uid === uid)
    const owed = () => {
      const events = store.owedMail(0).mails.flatMap(({ changes }) => changes)
      store.markMailSent(events.map(({ event }) => event.id))
      return events.map(({ event, item }) => [item.number, event.data.text])
    }
    const [first, second, related] = [addWorking(store), addWorking(store), addWorking(store)]
    waitFor(second, first)
    expect(() => waitFor(second, second)).toThrow('itself')
    store.link(related, [{ kind: 'item', ref: '1' }], BOT)
    expect(stands(second)).toBe(true)

    const closed = store.close(first, 'done', undefined, BOT)
    expect(closed.advice?.tip).toBe('Item 2 was waiting for this.')
    expect(owed()).toEqual([])
    // Waiting items are never returned as stopped In progress nudges.
    expect(stands(second)).toBe(true)

    store.set(first, { status: 'working' }, BOT)
    expect(stands(second)).toBe(true)
    store.ownerStatus({ uids: [first], to: 'done' }, OWNER)
    expect(owed()).toEqual([[2, 'Item 1 is Done.']])

    // Told once: no second mail after 3 days on the same wait. One put off holds nothing up.
    const late = 8e15
    expect(store.waitingCheckBacks(late, ['bot'], [])).toEqual([])
    store.ownerStatus({ uids: [first], to: 'planned' }, OWNER)
    expect(stands(second)).toBe(true)

    // Two that wait for each other hear of it after 3 days.
    waitFor(first, second)
    store.set(second, { status: 'working' }, BOT)
    waitFor(second, first)
    expect(new Set(store.waitingCheckBacks(late, ['bot'], []).map(({ uid }) => uid))).toEqual(
      new Set([first, second])
    )
    owed()

    // Closed together: the one that waited has nothing left to hear.
    store.ownerStatus({ uids: [first, second], to: 'done' }, OWNER)
    expect(owed().filter(([, text]) => text)).toEqual([])

    // Of two it waits for, one closes after a check: the other still gets one, 3 days after that.
    const [one, two, both] = [addWorking(store), addWorking(store), addWorking(store)]
    waitFor(both, one)
    store.link(both, [{ kind: 'item', ref: String(store.get(two)?.number) }], BOT)
    const day = 24 * 60 * 60 * 1000
    const since = store.get(both)?.updatedAt ?? 0
    const checked = (at: number) => store.waitingCheckBacks(at, ['bot'], []).map(({ uid }) => uid)
    expect(checked(since + 3 * day)).toEqual([both])
    const closedAt = since + 5 * day
    store.ownerStatus({ uids: [one], to: 'done' }, OWNER, closedAt)
    expect(store.nextWaitingCheckBackAt(['bot'], [])).toBe(closedAt + 3 * day)
    expect(checked(closedAt + 3 * day)).toEqual([both])
    expect(checked(late)).toEqual([])
  })

  it('answers a link saved after the other item closed, which no close will wake', () => {
    const store = open()
    const [target, waiting] = [addWorking(store), addWorking(store)]
    store.set(waiting, { status: 'waiting', note: 'item 1' }, BOT)
    const links = [{ kind: 'item' as const, ref: '1' }]
    expect(store.get(target)?.status).toBe('working')
    store.close(target, 'done', undefined, BOT)
    const told = { codes: ['already_closed'], tip: 'Item 1 is already done.' }
    expect(store.link(waiting, links, BOT).advice).toEqual(told)
    expect(store.link(waiting, links, BOT)).toMatchObject({ unchanged: true, advice: told })
    const added = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Follow up',
        status: 'planned',
        links
      },
      BOT
    )
    expect(added.advice).toEqual(told)
  })

  it('answers a move to Waiting with the linked items that closed before it', () => {
    const store = open()
    const [closed, , waiting] = [addWorking(store), addWorking(store), addWorking(store)]
    const links = ['1', '2'].map((ref) => ({ kind: 'item' as const, ref }))
    expect(store.link(waiting, links, BOT).advice).toBeUndefined()
    expect(store.close(closed, 'done', undefined, BOT).advice).toBeUndefined()
    const wait = { status: 'waiting' as const, note: 'items 1 and 2' }
    const told = { codes: ['already_closed'], tip: 'Item 1 is already done.' }
    expect(store.set(waiting, wait, BOT).advice).toEqual(told)
    expect(store.get(waiting)?.status).toBe('waiting')
    expect(store.set(waiting, wait, BOT)).toMatchObject({ unchanged: true, advice: told })
    expect(store.set(waiting, { status: 'working' }, BOT).advice).toBeUndefined()
  })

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

  it('lets a bot take back an empty Needs you, but never one that may hold a question', () => {
    const store = open()
    const empty = addWorking(store)
    store.set(empty, { status: 'needs_you' }, BOT)
    store.link(empty, [{ kind: 'pr', ref: 'acme/app#2' }], BOT)
    store.set(empty, { status: 'waiting', note: 'CI' }, BOT)
    expect(store.get(empty)!.status).toBe('waiting')

    const asked = addWorking(store)
    store.comment(asked, 'May I deploy?', BOT)
    store.link(asked, [{ kind: 'pr', ref: 'acme/app#1' }], BOT)
    store.set(asked, { status: 'needs_you' }, BOT)
    expect(() => store.set(asked, { status: 'waiting', note: 'CI' }, BOT)).toThrow()
    expect(store.get(asked)!.status).toBe('needs_you')

    const askedAfter = addWorking(store)
    store.set(askedAfter, { status: 'needs_you' }, BOT)
    store.comment(askedAfter, 'May I deploy?', BOT)
    expect(() => store.set(askedAfter, { status: 'waiting', note: 'CI' }, BOT)).toThrow()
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
