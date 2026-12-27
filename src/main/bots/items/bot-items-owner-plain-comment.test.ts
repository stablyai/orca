import { afterEach, expect, it } from 'vitest'
import { botItemEventId } from '../../../shared/bots/items/bot-items'
import SyncDatabase from '../../sqlite/sync-database'
import { ensureKeptWaitingAsks } from './bot-item-waiting-ask-keep'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { migrateBotItems } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

// A comment the owner types with no "Replying to" line goes as plain: it answers nothing. On a Needs you
// item with no open ask it hands the item back; while an ask is open it leaves the item, and the ask,
// waiting. Writes alone never keep a waiting ask, so the first tests read it paired from every event;
// the last two read it from the ask an item view kept before the write.

const NOW = 1_800_000_000_000
const AGENT: BotItemBotActor = { kind: 'bot', botId: 'agent', chatId: 'chat' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const HOSTS = 'Use these hostnames?'
const GO = 'Go ahead without a separate OK?'

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function item() {
  const db = new SyncDatabase(':memory:')
  migrateBotItems(db)
  ensureKeptWaitingAsks(db)
  const store = new BotItemsStore(db, false)
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: AGENT.botId,
      chatId: AGENT.chatId,
      source: { kind: 'home', title: null },
      title: 'Ship it',
      status: 'working',
      links: []
    },
    AGENT,
    NOW
  )
  const ask = (questions: string[], options = [{ label: 'Yes' }, { label: 'No' }]): number => {
    const asked = { questions: questions.map((prompt) => ({ prompt, options })) }
    store.set(uid, { status: 'needs_you', ask: asked }, AGENT, NOW)
    return store.get(uid)!.questionEvent!
  }
  const answerFirstLine = (asked: number) =>
    store.ownerComment(uid, `${HOSTS} → Yes`, OWNER, [], NOW, undefined, asked)
  // An item view's read, which keeps the waiting ask it works out.
  const view = () => store.viewRows([uid], true).waitingAsks[uid] ?? null
  const kept = () =>
    db.prepare('SELECT ask FROM item_waiting_asks WHERE item_uid = ?').get(uid)?.ask ?? null
  const plain = (text: string) => {
    store.markMailSent(
      store.owedMail(0).mails.flatMap((mail) => mail.changes.map(({ event }) => event.id))
    )
    store.ownerComment(uid, text, OWNER, [], NOW, undefined, undefined, true)
  }
  const last = (count: number) => store.events(uid, 0, 200).slice(-count)
  // What the plain comment's one mail carries: each change's kind and, for a move, where it went.
  const mailed = () =>
    store
      .owedMail(0)
      .mails.map((mail) =>
        mail.changes.map(({ event }) => [
          event.kind,
          event.data.to ?? null,
          event.data.cause ?? null
        ])
      )
  return { store, uid, ask, answerFirstLine, view, kept, plain, last, mailed }
}

it.each([
  {
    by: 'agent',
    toNeedsYou: (store: BotItemsStore, uid: string) =>
      store.set(uid, { status: 'needs_you' }, AGENT, NOW)
  },
  {
    by: 'owner',
    toNeedsYou: (store: BotItemsStore, uid: string) =>
      store.ownerStatus({ uids: [uid], to: 'needs_you' }, OWNER, NOW)
  }
])(
  'keeps an ask still open after a partial answer when the $by moves it to Needs you with no question',
  ({ toNeedsYou }) => {
    const { store, uid, ask, answerFirstLine, view, plain, last, mailed } = item()
    const asked = ask([HOSTS, GO])
    answerFirstLine(asked)
    toNeedsYou(store, uid)
    expect(store.get(uid)).toMatchObject({ status: 'needs_you', questionEvent: null })
    plain('Which hosts did you mean?')
    expect(store.get(uid)?.status).toBe('needs_you')
    expect(last(1)[0]).toMatchObject({
      kind: 'commented',
      data: { text: 'Which hosts did you mean?', plain: true }
    })
    expect(mailed()).toEqual([[['commented', null, null]]])
    expect(view()).toBe(botItemEventId(asked))
  }
)

it('names only the unanswered questions of a partly answered ask, however long the item', () => {
  const { store, uid, ask, answerFirstLine } = item()
  const asked = ask([HOSTS, GO])
  for (let i = 0; i < 60; i += 1) {
    store.comment(uid, `Update ${i}`, AGENT, [], NOW)
  }
  answerFirstLine(asked)
  const { advice } = store.set(uid, { status: 'needs_you' }, AGENT, NOW)
  expect(advice?.tip).toContain(`still needs an answer from your owner: "${GO}". The item moves`)
  // `orca bot item show` prints this, on every page.
  const openAsk = { eventId: botItemEventId(asked), questions: [GO] }
  expect(store.showRows(uid, 0, 50).openAsk).toEqual(openAsk)
  expect(store.showRows(uid, asked, 50).openAsk).toEqual(openAsk)
})
