// A bot takes back its open question by the ask id `orca bot item show` prints: only that
// question, only while it is still open, with one plain reason; the item's own chat wakes to pick
// its work up.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { botItemQuestionPairing } from '../../shared/bots/bot-item-question-answers'
import { botItemEventId } from '../../shared/bots/bot-items'
import { isSameBotSelfEcho } from '../runtime/rpc/methods/bots-items-mail'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { eventViewOf } from './bot-items-rows'
import { BotItemsStore } from './bot-items-store'

const NOW = 1_800_000_000_000
const MIN = 60_000
const THREAD: BotItemBotActor = { kind: 'bot', botId: 'reviewer', chatId: 'thread-chat' }
const HOME: BotItemBotActor = { kind: 'bot', botId: 'reviewer', chatId: 'home-chat' }
const OTHER_BOT: BotItemBotActor = { kind: 'bot', botId: 'designer', chatId: 'designer-home' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const REASON = 'Antigravity is signed in again.'

const stores: BotItemsStore[] = []
const cleanups: (() => void)[] = []
afterEach(() => {
  stores.splice(0).forEach((store) => store.dispose())
  cleanups.splice(0).forEach((cleanup) => cleanup())
})

function rig(path = ':memory:') {
  const store = BotItemsStore.open(path)
  stores.push(store)
  const item = () =>
    store.add(
      {
        ownerBotId: THREAD.botId,
        chatId: THREAD.chatId,
        source: { kind: 'thread', title: null },
        title: 'Review PR #51618',
        status: 'working',
        links: []
      },
      THREAD,
      NOW
    ).uid
  const ask = (uid: string, at = NOW, prompt = 'Can you sign in to Antigravity?') => {
    store.set(
      uid,
      {
        status: 'needs_you',
        comment: 'agy printed "Please sign in", so the review is held.',
        ask: { questions: [{ prompt, options: [{ label: 'Signed in' }, { label: 'Skip agy' }] }] }
      },
      THREAD,
      at
    )
    return store.get(uid)!.questionEvent!
  }
  const openAsk = (uid: string) => store.showRows(uid, 0, 100).rows.openAsks[uid]
  const last = (uid: string) => store.events(uid, 0, 200).at(-1)!
  return { store, item, ask, openAsk, last }
}

it('withdraws the open question by its ask id: In progress, no Needs you, one withdrawn line', () => {
  const { store, item, ask, openAsk, last } = rig()
  const uid = item()
  const askId = ask(uid)
  expect(openAsk(uid)).toBe(botItemEventId(askId))

  store.withdrawAsk(uid, askId, `  ${REASON}  `, THREAD, NOW + 61 * MIN)

  expect(store.get(uid)).toMatchObject({ status: 'working', questionEvent: null })
  expect(store.needsYou([THREAD.botId], NOW + 61 * MIN).counts).toEqual({})
  expect(openAsk(uid)).toBeUndefined()
  expect(last(uid)).toMatchObject({
    kind: 'status',
    actor: THREAD,
    data: { from: 'needs_you', to: 'working', cause: 'withdrawn', note: REASON, ask: askId }
  })
  // Its card reads Withdrawn, and nothing waits on the owner any more.
  const events = store.events(uid, 0, 200).map(eventViewOf)
  const entry = botItemQuestionPairing({ status: 'working' }, events).questions.get(
    botItemEventId(askId)
  )
  expect(entry).toMatchObject({ ended: 'withdrawn', waiting: false })
})

it('names the ask a withdraw takes: the waiting ask, else the bare move to Needs you, never the owner’s', () => {
  const { store, item, ask, openAsk } = rig()

  // A later Needs you comment that asks nothing leaves the earlier ask the open one.
  const kept = item()
  const keptAsk = ask(kept)
  store.set(kept, { status: 'needs_you', comment: 'Still holding the review.' }, THREAD, NOW + MIN)
  expect(store.get(kept)!.questionEvent).not.toBe(keptAsk)
  expect(openAsk(kept)).toBe(botItemEventId(keptAsk))
  expect(() =>
    store.withdrawAsk(kept, store.get(kept)!.questionEvent!, REASON, THREAD, NOW + 2 * MIN)
  ).toThrow(expect.objectContaining({ code: 'question_closed' }))
  store.withdrawAsk(kept, keptAsk, REASON, THREAD, NOW + 3 * MIN)
  expect(store.get(kept)!.status).toBe('working')

  // A bare move to Needs you: the move itself, newest by id.
  const bare = item()
  store.set(bare, { status: 'needs_you' }, THREAD, NOW)
  const moved = store.events(bare, 0, 200).at(-1)!
  expect(store.get(bare)!.questionEvent).toBeNull()
  expect(openAsk(bare)).toBe(botItemEventId(moved.id))
  store.withdrawAsk(bare, moved.id, REASON, THREAD, NOW + MIN)
  expect(store.get(bare)!.status).toBe('working')

  // The owner put it on Needs you: no question of the bot's to take back.
  const owners = item()
  store.ownerStatus({ uids: [owners], to: 'needs_you' }, OWNER, NOW)
  const ownerMove = store.events(owners, 0, 200).at(-1)!
  expect(openAsk(owners)).toBeUndefined()
  expect(() => store.withdrawAsk(owners, ownerMove.id, REASON, THREAD, NOW + MIN)).toThrow(
    expect.objectContaining({ code: 'question_closed' })
  )
  expect(store.get(owners)!.status).toBe('needs_you')
})

it('refuses an old ask id, another bot, and a reason that is empty, multi-line or too long', () => {
  const { store, item, ask } = rig()
  const uid = item()
  const first = ask(uid)
  const second = ask(uid, NOW + MIN, 'Use the Gemini CLI instead of agy?')
  const refused = (askId: number, reason: string, by: BotItemBotActor, code: string) =>
    expect(() => store.withdrawAsk(uid, askId, reason, by, NOW + 2 * MIN)).toThrow(
      expect.objectContaining({ code })
    )
  refused(first, REASON, THREAD, 'question_closed')
  refused(second, REASON, OTHER_BOT, 'not_owner')
  refused(second, '   ', THREAD, 'invalid_argument')
  refused(second, 'Signed in.\nRan agy models.', THREAD, 'invalid_argument')
  refused(second, 'Signed in.\u2028Ran agy models.', THREAD, 'invalid_argument')
  refused(second, 'x'.repeat(141), THREAD, 'invalid_argument')
  expect(store.get(uid)).toMatchObject({ status: 'needs_you', questionEvent: second })
  store.withdrawAsk(uid, second, 'x'.repeat(140), THREAD, NOW + 3 * MIN)
  expect(store.get(uid)!.status).toBe('working')
})

it('lets whichever lands first win between an owner answer and a withdraw', () => {
  const { store, item, ask, last } = rig()
  const answered = item()
  const answeredAsk = ask(answered)
  store.ownerComment(answered, 'Signed in', OWNER, [], NOW + MIN, undefined, answeredAsk)
  expect(() => store.withdrawAsk(answered, answeredAsk, REASON, THREAD, NOW + 2 * MIN)).toThrow(
    expect.objectContaining({ code: 'question_closed' })
  )
  expect(last(answered).data).toMatchObject({ cause: 'answer' })

  // Withdrawn first: the owner's late quick reply is refused as changed; it stays In progress.
  const withdrawn = item()
  const withdrawnAsk = ask(withdrawn)
  store.withdrawAsk(withdrawn, withdrawnAsk, REASON, THREAD, NOW + MIN)
  expect(() =>
    store.ownerComment(withdrawn, 'Signed in', OWNER, [], NOW + 2 * MIN, undefined, withdrawnAsk)
  ).toThrow(expect.objectContaining({ code: 'item_changed' }))
  expect(last(withdrawn).data).toMatchObject({ cause: 'withdrawn' })
  expect(store.get(withdrawn)!.status).toBe('working')
})

it('refuses an ask the owner answered while the item stayed on Needs you', () => {
  const { store, item, ask, openAsk } = rig()
  const uid = item()
  const askId = ask(uid)
  store.ownerStatus({ uids: [uid], to: 'needs_you', comment: 'Signed in' }, OWNER, NOW + MIN)
  expect(store.get(uid)).toMatchObject({ status: 'needs_you', questionEvent: askId })
  expect(openAsk(uid)).toBeUndefined()
  expect(() => store.withdrawAsk(uid, askId, REASON, THREAD, NOW + 2 * MIN)).toThrow(
    expect.objectContaining({ code: 'question_closed' })
  )
  expect(store.get(uid)!.status).toBe('needs_you')
})

it('marks the item chat closed only when the chat checked is still the item chat', () => {
  const { store, item, ask, last } = rig()
  const checked = item()
  store.withdrawAsk(checked, ask(checked), REASON, HOME, NOW + MIN, THREAD.chatId)
  expect(last(checked).data).toMatchObject({
    cause: 'withdrawn',
    itemChatClosed: true,
    closedChatId: THREAD.chatId
  })
  // Delivered for the chat it checked, it is only an echo where it lands; for a chat the item moved
  // to since, it is news.
  const [owed] = store
    .owedMail(0)
    .mails.filter((mail) => mail.chatId === THREAD.chatId)
    .slice(-1)
  expect(isSameBotSelfEcho(THREAD.botId, owed!.changes, HOME.chatId, THREAD.chatId)).toBe(true)
  expect(isSameBotSelfEcho(THREAD.botId, owed!.changes, HOME.chatId, 'chat-moved-to')).toBe(false)

  // A check of a chat the item has since left counts for nothing.
  const moved = item()
  store.withdrawAsk(moved, ask(moved), REASON, HOME, NOW + MIN, 'chat-it-left')
  expect(last(moved).data).toMatchObject({ cause: 'withdrawn' })
  expect(last(moved).data).not.toHaveProperty('itemChatClosed')
})

it('withdraws on a snoozed item and keeps the snooze', () => {
  const { store, item, ask } = rig()
  const uid = item()
  const askId = ask(uid)
  const until = NOW + 5 * 60 * MIN
  store.ownerSnooze(
    { items: [{ uid, othersLastEventId: store.get(uid)!.lastEventId }], until },
    OWNER,
    NOW + MIN
  )
  store.withdrawAsk(uid, askId, REASON, THREAD, NOW + 2 * MIN)
  expect(store.get(uid)).toMatchObject({ status: 'working', snoozedUntil: until })
})

it("wakes the item's own chat when another chat of the bot withdrew its question", () => {
  const { store, item, ask } = rig()
  const elsewhere = item()
  const elsewhereAsk = ask(elsewhere)
  const before = store.owedMail(0).mails.length
  store.withdrawAsk(elsewhere, elsewhereAsk, REASON, HOME, NOW + MIN)
  const owed = store.owedMail(0).mails
  expect(owed).toHaveLength(before + 1)
  const mail = owed.at(-1)!
  expect(mail).toMatchObject({ ownerBotId: THREAD.botId, chatId: THREAD.chatId })
  // The bot's own change from another chat, yet no echo: the held work waits in that chat.
  expect(isSameBotSelfEcho(THREAD.botId, mail.changes)).toBe(false)

  // Withdrawn in the item's own chat: that turn carries on, nothing is owed.
  const here = item()
  const hereAsk = ask(here)
  const owedBefore = store.owedMail(0).mails.length
  store.withdrawAsk(here, hereAsk, REASON, THREAD, NOW + MIN)
  expect(store.owedMail(0).mails).toHaveLength(owedBefore)
})

it('refuses a closed item as a question no longer open, after ownership, and changes nothing', () => {
  const { store, item, ask } = rig()
  const uid = item()
  const askId = ask(uid)
  store.close(uid, 'done', undefined, THREAD, undefined, NOW + MIN)
  const before = { row: store.get(uid), events: store.events(uid, 0, 200) }
  expect(() => store.withdrawAsk(uid, askId, REASON, OTHER_BOT, NOW + 2 * MIN)).toThrow(
    expect.objectContaining({ code: 'not_owner' })
  )
  expect(() => store.withdrawAsk(uid, askId, REASON, THREAD, NOW + 2 * MIN)).toThrow(
    expect.objectContaining({ code: 'question_closed' })
  )
  expect(store.get(uid)).toEqual(before.row)
  expect(store.events(uid, 0, 200)).toEqual(before.events)
})

it('never lets a late reply to a withdrawn or replaced question answer the newer one', () => {
  const { store, item, ask } = rig()
  const late = (uid: string, toAsk: number) =>
    expect(() =>
      store.ownerComment(uid, 'Signed in', OWNER, [], NOW + 9 * MIN, undefined, toAsk)
    ).toThrow(expect.objectContaining({ code: 'item_changed' }))

  const withdrawn = item()
  const first = ask(withdrawn)
  store.withdrawAsk(withdrawn, first, REASON, THREAD, NOW + MIN)
  const newer = ask(withdrawn, NOW + 2 * MIN, 'Use the Gemini CLI instead of agy?')
  const before = store.events(withdrawn, 0, 200)
  late(withdrawn, first)
  expect(store.get(withdrawn)).toMatchObject({ status: 'needs_you', questionEvent: newer })
  expect(store.events(withdrawn, 0, 200)).toEqual(before)

  const replaced = item()
  const old = ask(replaced)
  const current = ask(replaced, NOW + MIN, 'Use the Gemini CLI instead of agy?')
  late(replaced, old)
  expect(store.get(replaced)).toMatchObject({ status: 'needs_you', questionEvent: current })
})

it('keeps `bot item show` read-only inside its snapshot: the open ask is kept before it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-withdraw-show-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'bot-items.sqlite')
  const { store, item, ask } = rig(path)
  const uid = item()
  const askId = ask(uid)
  const file = new DatabaseSync(path)
  cleanups.unshift(() => file.close())
  const kept = () => file.prepare('SELECT ask FROM item_waiting_asks WHERE item_uid = ?').get(uid)
  // Writes never keep the waiting ask, so the first show finds none and works it out.
  expect(kept()).toBeUndefined()
  expect(store.showRows(uid, 0, 100).rows.openAsks[uid]).toBe(botItemEventId(askId))
  // Kept outside the snapshot, it survives the snapshot's rollback: the next show reads it.
  expect(kept()).toMatchObject({ ask: askId })
  expect(store.showRows(uid, 0, 100).rows.openAsks[uid]).toBe(botItemEventId(askId))
})
