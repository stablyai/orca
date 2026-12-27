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

  it('refuses Waiting and tips a comment with the open question and a command only it can use', () => {
    const store = open()
    const uid = addWorking(store)
    const ask = (prompt: string) =>
      store.set(uid, { status: 'needs_you', ask: { questions: [{ prompt, options: [] }] } }, BOT)
    const versionIn = (text: string) =>
      Number(/--expected-version (\d+) --status in-progress/.exec(text)?.[1])
    const refusal = () => {
      try {
        store.set(uid, { status: 'waiting', note: 'Sam decides' }, BOT)
      } catch (error) {
        return String(error)
      }
      throw new Error('Waiting was allowed')
    }
    ask('Ship the blue banner?')
    // A later comment that asks nothing leaves the ask open: both are named.
    const noted = store.set(uid, { status: 'needs_you', comment: 'The mockup is ready.' }, BOT)
    expect(noted.advice?.tip).toContain('earlier question is still open')
    expect(noted.advice?.tip).not.toContain('in-progress')
    // Nor does an edit that repeats the status without a comment.
    const retitled = store.set(uid, { status: 'needs_you', title: 'Ship the banner' }, BOT)
    expect(retitled.advice).toEqual(noted.advice)
    expect(refusal()).toContain('"Ship the blue banner?", "The mockup is ready."')

    const tip = store.comment(uid, 'Asked Sam.', BOT).advice!.tip
    expect(tip).toContain('"Ship the blue banner?"')
    expect(tip).toContain('every open question')
    expect(store.get(uid)!.status).toBe('needs_you')

    // A question asked since is never cleared by the older command.
    ask('Ship the green banner?')
    const answered = (text: string) => () =>
      store.set(
        uid,
        { status: 'working', expectedVersion: versionIn(text), comment: 'Ask Sam' },
        BOT
      )
    expect(answered(tip)).toThrow(/changed since you looked/)
    const now = refusal()
    expect(now).toContain('"Ship the green banner?"')
    expect(now).not.toContain('blue')
    answered(now)()
    store.set(uid, { status: 'waiting', note: 'Sam decides' }, BOT)
    expect(store.get(uid)!.status).toBe('waiting')
    expect(store.comment(uid, 'Still waiting.', BOT).advice).toBeUndefined()
  })

  it('quotes only what the assistant wrote, cut short, and offers no command when that is nothing', () => {
    const store = open()
    const uid = addWorking(store)
    const tipAfter = (comment: string) => {
      store.set(uid, { status: 'needs_you', comment }, BOT)
      return store.comment(uid, 'Update.', BOT).advice?.tip
    }
    expect(tipAfter('word '.repeat(1_000))!.length).toBeLessThan(500)
    expect(tipAfter('![](preview.png)')).toBeUndefined()

    store.set(uid, { status: 'working' }, BOT)
    store.ownerStatus({ uids: [uid], to: 'needs_you', comment: 'Hold until Monday' }, OWNER)
    expect(store.comment(uid, 'Update.', BOT).advice).toBeUndefined()
    expect(() => store.set(uid, { status: 'waiting', note: 'Monday' }, BOT)).toThrow(
      /stays Needs you; put the wait in a comment/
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
