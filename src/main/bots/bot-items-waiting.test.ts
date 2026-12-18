import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BOT_ITEMS_MIGRATIONS, migrateBotItems } from './bot-items-schema'
import { botItemChangeMail } from './bot-items-mail-text'
import { BotItemsStore } from './bot-items-store'
import {
  BOT_ITEM_WAITING_CHECK_BACK_MS,
  BotItemWaitingCheckBacks
} from './bot-item-waiting-check-back'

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

  function waitText(store: BotItemsStore, uid: string): string | null {
    const item = store.get(uid)!
    const event = item.waitEvent === null ? undefined : store.events(uid, item.waitEvent - 1, 1)[0]
    return item.status === 'waiting' && typeof event?.data.note === 'string'
      ? event.data.note
      : null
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

  it('needs what it waits on, keeps it through comments, and ends when its bot starts a worker', () => {
    const store = open()
    const uid = addWorking(store)
    expect(() => store.set(uid, { status: 'waiting' }, BOT)).toThrow(/needs --note/)
    expect(() => store.set(uid, { status: 'waiting', note: 'a\nb' }, BOT)).toThrow(/one line/)
    store.set(uid, { status: 'waiting', note: 'CI on #47193' }, BOT)
    store.comment(uid, 'CI is still running.', BOT)
    expect(waitText(store, uid)).toBe('CI on #47193')
    store.set(uid, { status: 'waiting', note: 'Review on #47193' }, BOT)
    expect(waitText(store, uid)).toBe('Review on #47193')
    store.linkStartedWorker(uid, 'ctx_fix', BOT)
    expect(store.get(uid)).toMatchObject({ status: 'working', waitEvent: null })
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

  it('never hides the owner’s open question behind Waiting', () => {
    const store = open()
    const uid = addWorking(store)
    store.set(uid, { status: 'needs_you', comment: 'Which branch?' }, BOT)
    expect(() => store.set(uid, { status: 'waiting', note: 'CI' }, BOT)).toThrow(/stays Needs you/)
    expect(store.get(uid)!.status).toBe('needs_you')
  })

  it('takes back only its own usage-limit wait', () => {
    const store = open()
    const mine = addWorking(store)
    const bots = addWorking(store)
    store.usageLimitWait(mine, 'Claude usage resets Nov 26, 9:00 AM')
    expect(waitText(store, mine)).toBe('Claude usage resets Nov 26, 9:00 AM')
    store.set(bots, { status: 'waiting', note: 'Deploy of #9' }, BOT)
    store.usageLimitWait(mine, null)
    store.usageLimitWait(bots, null)
    expect(store.get(mine)!.status).toBe('working')
    expect(waitText(store, bots)).toBe('Deploy of #9')
  })

  it('tells the owner what to fix in plain words, with no command flags', () => {
    const store = open()
    const uid = addWorking(store)
    const owner = { kind: 'owner' as const }
    expect(() => store.ownerStatus({ uids: [uid], to: 'waiting', note: 'a\nb' }, owner)).toThrow(
      /^Keep what it waits on to one line, up to 200 characters\.$/
    )
    expect(() => store.ownerStatus({ uids: [uid], to: 'waiting' }, owner)).toThrow(
      /^Say what it waits on\.$/
    )
  })

  it('checks back once after 3 days on note-only Waiting items without resetting stale, skipping active waits, PR watches, and snoozes, and re-arms on a new Waiting episode', () => {
    const DAY = 24 * 60 * 60 * 1000
    const t0 = Date.UTC(2026, 11, 1, 0, 0, 0)
    const store = open()
    const noteOnly = addWorking(store)
    const withWait = addWorking(store)
    const withPrWatch = addWorking(store)
    const snoozed = addWorking(store)
    const usageLimit = addWorking(store)

    store.set(noteOnly, { status: 'waiting', note: 'Alice deploy' }, BOT, t0)
    store.set(withWait, { status: 'waiting', note: 'CI wait' }, BOT, t0)
    store.set(withPrWatch, { status: 'waiting', note: 'PR review' }, BOT, t0)
    store.link(withPrWatch, [{ kind: 'pr', ref: 'acme/app#42' }], BOT, {}, t0)
    expect(
      store.prWatchArm({
        botId: BOT.botId,
        chatId: BOT.chatId,
        prSubject: 'acme/app#42',
        itemUid: withPrWatch,
        lastEventId: store.get(withPrWatch)!.lastEventId,
        now: t0
      }).watch
    ).not.toBeNull()
    store.set(snoozed, { status: 'waiting', note: 'Snoozed wait' }, BOT, t0)
    store.ownerSnooze(
      {
        items: [{ uid: snoozed, othersLastEventId: store.get(snoozed)!.lastEventId }],
        until: t0 + 5 * DAY
      },
      OWNER,
      t0
    )
    store.usageLimitWait(usageLimit, 'Claude usage resets tomorrow', t0)

    const activityBefore = store.get(noteOnly)!.lastActivityAt
    expect(BOT_ITEM_WAITING_CHECK_BACK_MS).toBe(3 * DAY)

    // Paused / deleted bots (not in activeBotIds) are skipped completely.
    expect(store.nextWaitingCheckBackAt(['other-bot'], [withWait])).toBeNull()
    expect(store.waitingCheckBacks(t0 + 3 * DAY, ['other-bot'], [withWait])).toEqual([])

    // Earliest due time is noteOnly at t0 + 3d.
    expect(store.nextWaitingCheckBackAt([BOT.botId], [withWait])).toBe(t0 + 3 * DAY)

    // Before 3 days: nothing checks back.
    expect(store.waitingCheckBacks(t0 + 3 * DAY - 1, [BOT.botId], [withWait])).toEqual([])

    // At 3 days: only noteOnly checks back, once; active wait, active PR watch, snoozed, and usage-limit are skipped.
    expect(store.waitingCheckBacks(t0 + 3 * DAY, [BOT.botId], [withWait])).toEqual([
      { uid: noteOnly, ownerBotId: BOT.botId }
    ])
    // Second pass in the same Waiting episode is a no-op; next due is snoozed at t0 + 5d.
    expect(store.waitingCheckBacks(t0 + 4 * DAY, [BOT.botId], [withWait])).toEqual([])
    expect(store.nextWaitingCheckBackAt([BOT.botId], [withWait])).toBe(t0 + 5 * DAY)
    // Check-back never resets last_activity_at (stale clock).
    expect(store.get(noteOnly)!.lastActivityAt).toBe(activityBefore)

    // Mail text names the item, wait note, and next actions.
    const { mails } = store.owedMail(0)
    expect(mails).toHaveLength(1)
    const rendered = botItemChangeMail(mails[0]!.changes)
    expect(rendered?.body).toContain(
      `Item ${store.get(noteOnly)!.number} has waited 3 days on 'Alice deploy' with nothing set to wake you. Check it, then set a wait, move it, or close it.`
    )
    store.markMailSent(mails[0]!.changes.map(({ event }) => event.id))

    // Once snooze expires, the snoozed item becomes eligible; after it checks back, nothing remains due.
    expect(store.waitingCheckBacks(t0 + 5 * DAY, [BOT.botId], [withWait])).toEqual([
      { uid: snoozed, ownerBotId: BOT.botId }
    ])
    expect(store.nextWaitingCheckBackAt([BOT.botId], [withWait])).toBeNull()

    // Re-setting Waiting starts a new 3-day episode that checks back once at +3d.
    const tNew = t0 + 5 * DAY
    store.set(noteOnly, { status: 'waiting', note: 'Bob approval' }, BOT, tNew)
    expect(store.waitingCheckBacks(tNew + 3 * DAY - 1, [BOT.botId], [withWait])).toEqual([])
    expect(store.waitingCheckBacks(tNew + 3 * DAY, [BOT.botId], [withWait])).toEqual([
      { uid: noteOnly, ownerBotId: BOT.botId }
    ])
    expect(store.waitingCheckBacks(tNew + 4 * DAY, [BOT.botId], [withWait])).toEqual([])
  })

  it('sleeps in memory when no check-back is due and never calls waitingCheckBacks on empty passes', async () => {
    const DAY = 24 * 60 * 60 * 1000
    const t0 = Date.UTC(2026, 11, 1, 0, 0, 0)
    const store = open()
    const uid = addWorking(store)
    store.set(uid, { status: 'waiting', note: 'Deploy' }, BOT, t0)

    let paused = true
    let existingStoreCalls = 0
    let writeCalls = 0
    let mailsSent = 0
    const driver = new BotItemWaitingCheckBacks({
      bots: () => [{ id: BOT.botId, paused }],
      automations: () => [],
      existingStore: async () => {
        existingStoreCalls += 1
        return {
          itemsLinking: async (kind, refs) => store.itemsLinking(kind, refs),
          nextWaitingCheckBackAt: async (bots, skip) => store.nextWaitingCheckBackAt(bots, skip),
          waitingCheckBacks: async (now, bots, skip) => {
            writeCalls += 1
            return store.waitingCheckBacks(now, bots, skip)
          }
        }
      },
      changed: () => undefined,
      sendOwedMail: async () => {
        mailsSent += 1
      }
    })

    // Paused bot: zero store opens.
    await driver.tick(t0 + 4 * DAY)
    expect(existingStoreCalls).toBe(0)

    // Unpaused before 3d: one read-only probe, zero write calls; stays asleep across repeated ticks until 3d.
    paused = false
    await driver.tick(t0 + DAY)
    await driver.tick(t0 + 2 * DAY)
    expect(existingStoreCalls).toBe(1)
    expect(writeCalls).toBe(0)

    // At 3d: wakes once, writes once, sends mail once, then sleeps with zero further store opens.
    await driver.tick(t0 + 3 * DAY)
    await driver.tick(t0 + 4 * DAY)
    expect(existingStoreCalls).toBe(2)
    expect(writeCalls).toBe(1)
    expect(mailsSent).toBe(1)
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
