// Open asks get re-verified: an item ask unanswered for an hour wakes its bot's Home Chat once, with
// Orca's item mail, and the bot withdraws it by its ask id when its premise no longer holds. Real items
// file, real orchestration file, the real mail custody answer; the chat side is the pass's own deps.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import { botItemAskRecheckMailId } from '../../shared/bots/bot-item-ask-recheck-mail'
import { botItemQuestionPairing } from '../../shared/bots/bot-item-question-answers'
import { botItemEventId } from '../../shared/bots/bot-items'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { sessionMailTaker } from '../runtime/orchestration/db/messages/mail-taker'
import { structuredMailOwed } from '../runtime/orchestration/mailbox/structured-mail/structured-mail-custody'
import { ownerAdjustedOwed } from '../runtime/orchestration/structured-mail-owner-narrowing'
import {
  ASK_RECHECK_AFTER_MS,
  BotItemAskRechecks,
  type BotItemAskRecheckDeps
} from './bot-item-ask-recheck'
import type { BotItemsRemote } from './bot-items-ops'
import { eventViewOf } from './bot-items-rows'
import { BotItemsStore } from './bot-items-store'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const T0 = 1_800_000_000_000
const HOME = '54889ba4-947c-4531-8221-8ab6aea262a9'
const NEW_HOME = '6b1f5a3e-9d2c-4e7a-8f10-2c3d4e5f6a7b'
const THREAD = '2b86d615-52cf-490c-9514-563960ec11d0'
const MEMBER = 'bot-group-member-6f1c2d'
const OTHER_HOME = '9745ea23-ea63-43d8-9a38-7ac457e021b7'
const BOT_ID = 'eng-reviewer'
const OTHER_BOT_ID = 'ux-designer'
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const SIGN_IN = 'Can you sign in to Antigravity?'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

function actor(chatId: string, botId = BOT_ID): BotItemBotActor {
  return { kind: 'bot', botId, chatId }
}

function botOf(id: string, home: string | null, extra: Partial<Bot> = {}): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pass reads only these fields.
  return { id, name: id, chatSessionId: home, paused: false, ...extra } as Bot
}

/** The bots DB worker's async face of a store this test opens in-process. */
function remoteOf(store: BotItemsStore): BotItemsRemote {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every op answers as the store's own method.
  return new Proxy(store, {
    get: (target, op) => {
      const value: unknown = Reflect.get(target, op)
      return typeof value === 'function'
        ? (...args: unknown[]) => Promise.resolve().then(() => value.apply(target, args))
        : value
    }
  }) as unknown as BotItemsRemote
}

function rig() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-ask-recheck-'))
  const itemsPath = join(dir, 'bot-items.sqlite')
  const mailPath = join(dir, 'orchestration.sqlite')
  const state = {
    itemsPath,
    store: BotItemsStore.open(itemsPath),
    db: new OrchestrationDb(mailPath),
    bots: [botOf(BOT_ID, HOME), botOf(OTHER_BOT_ID, OTHER_HOME)],
    held: new Set<string>(),
    homeAsked: [] as string[],
    hostStarts: 0,
    arrived: [] as { to: string; at: number }[],
    withdrawn: [] as string[],
    redriven: [] as string[],
    now: T0
  }
  cleanups.push(() => {
    state.store.dispose()
    state.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const deps = (): BotItemAskRecheckDeps => ({
    enabled: () => true,
    store: () => remoteOf(state.store),
    db: () => state.db,
    bots: () => state.bots,
    ensureHost: async () => {
      state.hostStarts++
    },
    homeChat: (bot) => {
      state.homeAsked.push(bot.id)
      return bot.chatSessionId
    },
    holdsMail: async (sessionId) => state.held.has(sessionId),
    notifyArrived: (to) => state.arrived.push({ to, at: state.now }),
    withdrawStale: (mailboxes) => state.withdrawn.push(...mailboxes),
    redrive: (sessionId) => state.redriven.push(sessionId),
    chatTitle: (chatId) => (chatId === THREAD ? 'Review of #51618' : null)
  })
  let rechecks = new BotItemAskRechecks(deps())
  const tick = async (at: number) => {
    state.now = at
    await rechecks.tick(at)
  }
  const changed = async (uids: string[], at: number) => {
    state.now = at
    await rechecks.itemsChanged(uids, at)
  }
  /** A restart: both files reopened, the pass rebuilt with nothing in memory. */
  const restart = () => {
    state.store.dispose()
    state.db.close()
    state.store = BotItemsStore.open(itemsPath)
    state.db = new OrchestrationDb(mailPath)
    rechecks = new BotItemAskRechecks(deps())
  }
  const item = (chatId = THREAD, at = T0, botId = BOT_ID) =>
    state.store.add(
      {
        ownerBotId: botId,
        chatId,
        source: { kind: chatId === THREAD ? 'thread' : 'chat', title: null },
        title: 'Review PR #51618',
        status: 'working',
        links: []
      },
      actor(chatId, botId),
      at
    ).uid
  /** The bot's Needs you ask; its open ask id. */
  const ask = (uid: string, at: number, prompt = SIGN_IN, chatId = THREAD, botId = BOT_ID) => {
    state.store.set(
      uid,
      {
        status: 'needs_you',
        comment: 'agy printed "Please sign in", so the review is held.',
        ask: { questions: [{ prompt, options: [{ label: 'Signed in' }, { label: 'Skip agy' }] }] }
      },
      actor(chatId, botId),
      at
    )
    return state.store.get(uid)!.questionEvent!
  }
  const mail = (uid: string, askId: number) =>
    state.db.getMessageById(botItemAskRecheckMailId(uid, askId))
  /** What the chat's mail custody answers for this wake, with the bot's owner narrowing on top. */
  const owed = (uid: string, askId: number, sessionId = HOME) => {
    const ids = [botItemAskRecheckMailId(uid, askId)]
    const custody = structuredMailOwed({
      db: state.db,
      sessionId,
      mailboxHandle: `orca_session_id:${sessionId}`,
      messageIds: ids,
      resolve: () => ({ sessionId, dispatchId: null }),
      unresolved: () => 'unverifiable',
      ended: () => false
    })
    return ownerAdjustedOwed(
      custody,
      { narrowBatch: (_session, rows) => rechecks.narrow(rows), mailHeld: () => false },
      sessionId,
      ids,
      state.db
    )
  }
  const homeMail = () => state.db.getAllMessages(`orca_session_id:${HOME}`, 50)
  return {
    state,
    tick,
    changed,
    restart,
    item,
    ask,
    mail,
    owed,
    homeMail,
    get rechecks() {
      return rechecks
    }
  }
}

it('replays the incident: one wake at 1 h to Home Chat, the bot re-probes and withdraws', async () => {
  const r = rig()
  const uid = r.item()
  const askId = r.ask(uid, T0)
  const eventsAfterAsk = r.state.store.events(uid, 0, 100).length
  // The non-compliant bot never re-probes on its own; only the wake makes it look.
  let probes = 0
  const probe = () => {
    probes++
    return 'signed in'
  }

  await r.tick(T0 + 59 * MIN)
  expect(r.mail(uid, askId)).toBeUndefined()
  expect(probes).toBe(0)

  await r.tick(T0 + ASK_RECHECK_AFTER_MS)
  const wake = r.mail(uid, askId)!
  expect(wake).toBeDefined()
  expect(wake.id).toBe(`msg_item_recheck_${uid}_${botItemEventId(askId)}`)
  expect(wake.from_handle).toBe(BOT_ITEM_MAIL_SENDER)
  expect(wake.to_handle).toBe(`orca_session_id:${HOME}`)
  const number = r.state.store.get(uid)!.number
  expect(wake.body).toContain(`#${number}`)
  expect(wake.body).toContain(`bot item ask withdraw ${number} --ask ${botItemEventId(askId)}`)
  expect(wake.body).toContain('Your entire final message is exactly NO_REPLY')
  expect(wake.body).toContain(SIGN_IN)
  expect(JSON.parse(wake.payload!)).toEqual({ recheck: { uid, ask: botItemEventId(askId) } })
  expect(r.state.arrived).toEqual([{ to: `orca_session_id:${HOME}`, at: T0 + HOUR }])
  // The wake is mail only: nothing on the item, so nothing for the owner there.
  expect(r.state.store.events(uid, 0, 100)).toHaveLength(eventsAfterAsk)
  expect(r.owed(uid, askId)).toBe('owed')

  // Delivery: the chat reads its mail, re-runs the check, and withdraws by the ask id it was given.
  r.state.db.markAsRead([wake.id], sessionMailTaker(HOME))
  expect(probe()).toBe('signed in')
  r.state.store.withdrawAsk(uid, askId, 'Antigravity is signed in again.', actor(HOME), T0 + HOUR)
  await r.changed([uid], T0 + HOUR + 2 * MIN)

  expect(r.state.store.get(uid)).toMatchObject({ status: 'working', questionEvent: null })
  expect(r.state.store.needsYou()).toHaveLength(0)
  expect(r.state.withdrawn).toEqual([])
  await r.tick(T0 + HOUR + 3 * MIN)
  // Taken by the turn, then withdrawn: one wake, one withdraw; nothing retired.
  expect(r.state.store.askRecheckOutcomes()).toEqual({
    sent: 1,
    withdrawn: 1,
    retired: 0,
    skippedStale: 0
  })
  const pairing = botItemQuestionPairing(
    { status: 'working' },
    r.state.store.events(uid, 0, 100).map(eventViewOf)
  )
  expect(pairing.questions.get(botItemEventId(askId))?.ended).toBe('withdrawn')
})

it('leaves an ask whose premise still holds: one wake ever, nothing on the item', async () => {
  const r = rig()
  const uid = r.item()
  const askId = r.ask(uid, T0)
  const eventsAfterAsk = r.state.store.events(uid, 0, 100).length
  for (let at = T0; at <= T0 + 3 * DAY; at += 10 * MIN) {
    await r.tick(at)
  }
  expect(r.state.arrived).toHaveLength(1)
  expect(r.homeMail()).toHaveLength(1)
  expect(r.state.store.get(uid)).toMatchObject({ status: 'needs_you', questionEvent: askId })
  expect(r.state.store.events(uid, 0, 100)).toHaveLength(eventsAfterAsk)
}, 60_000)

it('never wakes for an ask answered, closed or snoozed before it is due', async () => {
  const r = rig()
  const answered = r.item()
  const answeredAsk = r.ask(answered, T0)
  const early = T0 + 20 * MIN
  r.state.store.ownerComment(answered, 'Signed in', OWNER, [], early, undefined, answeredAsk)
  const closed = r.item()
  const closedAsk = r.ask(closed, T0)
  const dropped = T0 + 30 * MIN
  r.state.store.close(closed, 'canceled', 'Review dropped.', actor(THREAD), undefined, dropped)
  const snoozed = r.item()
  const snoozedAsk = r.ask(snoozed, T0)
  r.state.store.ownerSnooze(
    {
      items: [{ uid: snoozed, othersLastEventId: r.state.store.get(snoozed)!.lastEventId }],
      until: T0 + 3 * HOUR
    },
    OWNER,
    T0 + 10 * MIN
  )
  for (let at = T0; at < T0 + 3 * HOUR; at += MIN) {
    await r.tick(at)
  }
  expect(r.mail(answered, answeredAsk)).toBeUndefined()
  expect(r.mail(closed, closedAsk)).toBeUndefined()
  expect(r.mail(snoozed, snoozedAsk)).toBeUndefined()
  await r.tick(T0 + 3 * HOUR + MIN)
  expect(r.mail(snoozed, snoozedAsk)).toBeDefined()
  expect(r.state.arrived).toHaveLength(1)
})

it('times a replaced ask from the new ask; a Needs you comment that asks nothing keeps the clock', async () => {
  const r = rig()
  const uid = r.item()
  const first = r.ask(uid, T0)
  const second = r.ask(uid, T0 + 30 * MIN, 'Use the Gemini CLI instead of agy?')
  r.state.store.set(
    uid,
    { status: 'needs_you', comment: 'Still holding the review.' },
    actor(THREAD),
    T0 + 50 * MIN
  )
  for (let at = T0; at <= T0 + 2 * HOUR; at += MIN) {
    await r.tick(at)
  }
  expect(r.mail(uid, first)).toBeUndefined()
  expect(r.mail(uid, second)).toBeDefined()
  expect(r.state.arrived).toEqual([{ to: `orca_session_id:${HOME}`, at: T0 + 90 * MIN }])
})

it('retires a queued wake whose ask was answered before the bot took it: custody says stale', async () => {
  const r = rig()
  const uid = r.item()
  const askId = r.ask(uid, T0)
  await r.tick(T0 + HOUR)
  expect(r.owed(uid, askId)).toBe('owed')

  r.state.store.ownerComment(uid, 'Signed in', OWNER, [], T0 + HOUR + 5 * MIN, undefined, askId)
  await r.changed([uid], T0 + HOUR + 5 * MIN)

  expect(r.state.db.areUnreadMessages(`orca_session_id:${HOME}`, [r.mail(uid, askId)!.id])).toBe(
    false
  )
  expect(r.owed(uid, askId)).toBe('stale')
  expect(r.state.withdrawn).toEqual([`orca_session_id:${HOME}`])
  // Retired wakes stay out of the withdraw rate's denominator.
  expect(r.state.store.askRecheckOutcomes()).toMatchObject({ sent: 0, retired: 1 })
})

it('retires an unread wake when Home Chat was replaced, and never wakes that ask again', async () => {
  const r = rig()
  const uid = r.item()
  const askId = r.ask(uid, T0)
  await r.tick(T0 + HOUR)
  r.state.bots = [botOf(BOT_ID, NEW_HOME), botOf(OTHER_BOT_ID, OTHER_HOME)]
  await r.tick(T0 + HOUR + MIN)
  expect(r.owed(uid, askId)).toBe('stale')
  for (let at = T0 + HOUR + 2 * MIN; at <= T0 + 4 * HOUR; at += 10 * MIN) {
    await r.tick(at)
  }
  expect(r.state.db.getAllMessages(`orca_session_id:${NEW_HOME}`, 50)).toHaveLength(0)
  expect(r.state.arrived).toHaveLength(1)
})

it('refuses a withdraw naming an ask that is no longer the open one', async () => {
  const r = rig()
  const uid = r.item()
  const first = r.ask(uid, T0)
  await r.tick(T0 + HOUR)
  const second = r.ask(uid, T0 + HOUR + MIN, 'Use the Gemini CLI instead of agy?')
  expect(() =>
    r.state.store.withdrawAsk(uid, first, 'Signed in again.', actor(HOME), T0 + HOUR + 2 * MIN)
  ).toThrow(expect.objectContaining({ code: 'question_closed' }))
  expect(r.state.store.get(uid)).toMatchObject({ status: 'needs_you', questionEvent: second })
})

it('wakes the Home Chat for an ask made in a Bot Group room, never the member chat', async () => {
  const r = rig()
  const uid = r.item(MEMBER)
  const askId = r.ask(uid, T0, SIGN_IN, MEMBER)
  await r.tick(T0 + HOUR)
  expect(r.mail(uid, askId)?.to_handle).toBe(`orca_session_id:${HOME}`)
  expect(r.state.db.getAllMessages(`orca_session_id:${MEMBER}`, 50)).toHaveLength(0)
})

it('touches nothing for a paused bot or a held chat, and wakes once each is free', async () => {
  const r = rig()
  const uid = r.item()
  const askId = r.ask(uid, T0)
  r.state.bots = [botOf(BOT_ID, HOME, { paused: true })]
  await r.tick(T0 + HOUR)
  expect(r.mail(uid, askId)).toBeUndefined()
  // Skipped before any chat is resolved and before the host is started: nothing created or shown.
  expect(r.state.homeAsked).toEqual([])
  expect(r.state.hostStarts).toBe(0)
  expect(r.state.store.askRecheckOutcomes().sent).toBe(0)

  // Its usage limit holds Home Chat's mail: deferred, nothing recorded.
  r.state.bots = [botOf(BOT_ID, HOME)]
  r.state.held.add(HOME)
  await r.tick(T0 + HOUR + MIN)
  expect(r.mail(uid, askId)).toBeUndefined()
  expect(r.homeMail()).toHaveLength(0)

  r.state.held.delete(HOME)
  await r.tick(T0 + HOUR + 2 * MIN)
  expect(r.mail(uid, askId)).toBeDefined()

  // No Home Chat taking mail now: deferred, never created.
  const other = r.item(THREAD, T0, OTHER_BOT_ID)
  const otherAsk = r.ask(other, T0, SIGN_IN, THREAD, OTHER_BOT_ID)
  r.state.bots = [botOf(BOT_ID, HOME), botOf(OTHER_BOT_ID, null)]
  await r.tick(T0 + 2 * HOUR)
  expect(r.mail(other, otherAsk)).toBeUndefined()
})

it('survives restarts: one wake at 1 h, never a second', async () => {
  const r = rig()
  const uid = r.item()
  const askId = r.ask(uid, T0)
  await r.tick(T0 + 30 * MIN)
  r.restart()
  await r.tick(T0 + HOUR)
  expect(r.mail(uid, askId)).toBeDefined()
  r.restart()
  await r.tick(T0 + HOUR + MIN)
  await r.tick(T0 + 5 * HOUR)
  expect(r.homeMail()).toHaveLength(1)
  expect(r.state.arrived).toHaveLength(1)
})

it('settles a crash at either step: intent kept but no mail, or mail in but not marked', async () => {
  const r = rig()
  // Crash after the intent, before the mail: the next start drops it and the ask is woken once.
  const before = r.item()
  const beforeAsk = r.ask(before, T0)
  r.state.store.askRecheckBegin({
    ask: beforeAsk,
    uid: before,
    messageId: botItemAskRecheckMailId(before, beforeAsk),
    sessionId: HOME,
    at: T0 + HOUR
  })
  // Crash after the mail, before its mark: the next start marks it sent and tells the chat again.
  const after = r.item()
  const afterAsk = r.ask(after, T0)
  r.state.store.askRecheckBegin({
    ask: afterAsk,
    uid: after,
    messageId: botItemAskRecheckMailId(after, afterAsk),
    sessionId: HOME,
    at: T0 + HOUR
  })
  r.state.db.insertMessage({
    id: botItemAskRecheckMailId(after, afterAsk),
    from: BOT_ITEM_MAIL_SENDER,
    to: `orca_session_id:${HOME}`,
    type: 'status',
    subject: 'Re-check your open question',
    body: 'wake',
    orcaAuthored: 'item-mail'
  })
  r.restart()
  // Until the start check has run, re-check mail waits.
  expect(r.rechecks.narrow([r.mail(after, afterAsk)!])).toEqual({ messages: [], ended: [] })
  await r.rechecks.start(T0 + HOUR + 5 * MIN)
  expect(r.state.arrived).toEqual([{ to: `orca_session_id:${HOME}`, at: T0 }])
  expect(r.mail(before, beforeAsk)).toBeUndefined()
  for (let at = T0 + HOUR + 10 * MIN; at <= T0 + 2 * HOUR; at += 10 * MIN) {
    await r.tick(at)
  }
  expect(r.mail(before, beforeAsk)).toBeDefined()
  expect(r.homeMail()).toHaveLength(2)
  expect(r.state.store.askRecheckOutcomes().sent).toBe(2)
})

it('holds re-check mail until the start check, then carries live and ends stale mail', async () => {
  const r = rig()
  const live = r.item()
  const liveAsk = r.ask(live, T0)
  const answered = r.item()
  const answeredAsk = r.ask(answered, T0)
  await r.tick(T0 + HOUR)
  await r.tick(T0 + HOUR + 4 * MIN)
  const late = T0 + HOUR + 5 * MIN
  r.state.store.ownerComment(answered, 'Signed in', OWNER, [], late, undefined, answeredAsk)
  r.restart()
  const rows = [r.mail(live, liveAsk)!, r.mail(answered, answeredAsk)!]
  // Before the start check, the chat's next pass carries neither.
  expect(r.rechecks.narrow(rows)).toEqual({ messages: [], ended: [] })
  await r.rechecks.start(T0 + HOUR + 6 * MIN)
  expect(r.state.redriven).toContain(HOME)
  expect(r.owed(live, liveAsk)).toBe('owed')
  expect(r.owed(answered, answeredAsk)).toBe('stale')
})

it('sweeps a backlog at three wakes per ten minutes, skipping held chats and Stale asks', async () => {
  const r = rig()
  const start = T0 + 10 * DAY
  const asks: { uid: string; askId: number; age: number }[] = []
  for (let index = 0; index < 100; index++) {
    // From just over an hour to ten days old; the bot's default stale days are 5.
    const age = HOUR + Math.floor((index * 10 * DAY) / 100)
    const uid = r.item(THREAD, start - age)
    asks.push({ uid, askId: r.ask(uid, start - age), age })
  }
  // The other bot's Home Chat is held: its ask waits while the rest still go.
  const heldUid = r.item(THREAD, start - 4 * DAY, OTHER_BOT_ID)
  const heldAsk = r.ask(heldUid, start - 4 * DAY, SIGN_IN, THREAD, OTHER_BOT_ID)
  r.state.held.add(OTHER_HOME)

  for (let at = start; at <= start + 6 * HOUR; at += MIN) {
    await r.tick(at)
  }
  const times = r.state.arrived.map((entry) => entry.at)
  for (const at of times) {
    const inWindow = times.filter((other) => other > at - 10 * MIN && other <= at)
    expect(inWindow.length).toBeLessThanOrEqual(3)
  }
  const fresh = asks.filter(({ age }) => age < 5 * DAY)
  const stale = asks.filter(({ age }) => age >= 5 * DAY)
  for (const { uid, askId } of fresh) {
    expect(r.mail(uid, askId)).toBeDefined()
  }
  for (const { uid, askId } of stale) {
    expect(r.mail(uid, askId)).toBeUndefined()
  }
  expect(r.mail(heldUid, heldAsk)).toBeUndefined()
  expect(r.state.store.askRecheckOutcomes()).toEqual({
    sent: fresh.length,
    withdrawn: 0,
    retired: 0,
    skippedStale: stale.length
  })
}, 120_000)

it('does nothing on a read-only items file or without its table, and withdraw still works', async () => {
  const r = rig()
  const uid = r.item()
  const askId = r.ask(uid, T0)
  const file = new DatabaseSync(r.state.itemsPath)
  file.exec('DROP TABLE IF EXISTS item_ask_rechecks')
  file.close()
  await r.tick(T0 + HOUR)
  expect(r.mail(uid, askId)).toBeUndefined()
  r.state.store.withdrawAsk(uid, askId, 'Signed in again.', actor(HOME), T0 + HOUR + MIN)
  expect(r.state.store.get(uid)!.status).toBe('working')

  const readOnly = rig()
  const roUid = readOnly.item()
  const roAsk = readOnly.ask(roUid, T0)
  const roFile = new DatabaseSync(readOnly.state.itemsPath)
  roFile.exec('PRAGMA user_version = 999')
  roFile.close()
  readOnly.restart()
  await expect(readOnly.tick(T0 + HOUR)).resolves.toBeUndefined()
  expect(readOnly.mail(roUid, roAsk)).toBeUndefined()
})
