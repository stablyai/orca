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

describe('Structured waiting fields', () => {
  const stores: BotItemsStore[] = []
  afterEach(() => stores.splice(0).forEach((store) => store.dispose()))
  function open(): BotItemsStore {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    return store
  }
  const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot', chatId: 'home' }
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

  it('leaves an identical structured wait unchanged instead of starting a new wait', () => {
    const store = open()
    const uid = addWorking(store)
    const wait = {
      status: 'waiting' as const,
      note: 'Release is unscheduled',
      waitingOn: { type: 'external' as const, ref: 'release' },
      waitingRole: 'architect'
    }
    store.set(uid, wait, BOT, 1000)
    const first = store.get(uid)!
    const repeated = store.set(uid, wait, BOT, 2000)
    expect(repeated.unchanged).toBe(true)
    expect(store.get(uid)!.waitEvent).toBe(first.waitEvent)
    expect(
      store
        .events(uid, 0, 20)
        .filter((event) => event.kind === 'status' && event.data.to === 'waiting')
    ).toHaveLength(1)
  })

  it('preserves automatic usage-limit recovery when metadata is added to the same wait note', () => {
    const store = open()
    const uid = addWorking(store)
    store.usageLimitWait(uid, 'Usage limit resets at noon', 1000)
    const edited = store.set(
      uid,
      {
        status: 'waiting',
        note: 'Usage limit resets at noon',
        waitingOn: { type: 'external', ref: 'quota' },
        waitingRole: 'reviewer'
      },
      BOT,
      2000
    )
    expect(edited.unchanged).toBeUndefined()
    expect(store.usageLimitWaitUids()).toContain(uid)
    expect(store.usageLimitWait(uid, null, 3000)).not.toBeNull()
    expect(store.get(uid)!.status).toBe('working')
  })

  it('stores waitingOn and waitingRole on the wait event and updates when only they change', () => {
    const store = open()
    const uid = addWorking(store)
    expect(() => store.set(uid, { waitingRole: 'architect' }, BOT)).toThrow(
      /go with --status waiting/
    )
    store.set(
      uid,
      {
        status: 'waiting',
        note: 'Release is unscheduled',
        waitingOn: { type: 'external', ref: 'release' },
        waitingRole: 'architect'
      },
      BOT
    )
    expect(
      store.events(uid, 0, 20).findLast((event) => event.kind === 'status')?.data
    ).toMatchObject({
      to: 'waiting',
      note: 'Release is unscheduled',
      waitingOn: { type: 'external', ref: 'release' },
      waitingRole: 'architect'
    })

    store.set(
      uid,
      {
        status: 'waiting',
        note: 'Release is unscheduled',
        waitingOn: { type: 'worker', ref: 'ctx_release' },
        waitingRole: 'release-runner'
      },
      BOT
    )
    expect(
      store.events(uid, 0, 20).findLast((event) => event.kind === 'status')?.data
    ).toMatchObject({
      waitingOn: { type: 'worker', ref: 'ctx_release' },
      waitingRole: 'release-runner'
    })
  })
})
