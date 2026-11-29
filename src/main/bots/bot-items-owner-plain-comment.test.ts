import { afterEach, describe, expect, it } from 'vitest'
import { botItemEventId } from '../../shared/bots/bot-items'
import SyncDatabase from '../sqlite/sync-database'
import { ensureKeptWaitingAsks } from './bot-item-waiting-ask-keep'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { botItemChangeMail } from './bot-items-mail-text'
import { migrateBotItems } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

// A comment the owner types with no "Replying to" line goes as plain: it answers nothing. On a Needs you
// item with no open ask it hands the item back; while an ask is open it leaves the item, and the ask, waiting.

const NOW = 1_800_000_000_000
const AGENT: BotItemBotActor = { kind: 'bot', botId: 'agent', chatId: 'chat' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const HOSTS = 'Use these hostnames?'
const GO = 'Go ahead without a separate OK?'
const REPLIED =
  'Your owner replied on the item, so it moved to In progress. A new set of questions replaces any earlier ones still unanswered, so include an earlier question again only if it still matters.'

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

describe.each([
  { reads: 'kept waiting asks', keeps: true },
  { reads: 'waiting asks paired from every event', keeps: false }
])('a plain owner comment on a Needs you item, with $reads', ({ keeps }) => {
  function item() {
    const db = new SyncDatabase(':memory:')
    migrateBotItems(db)
    if (keeps) {
      ensureKeptWaitingAsks(db)
    }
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
    // What the item's view reads first (and, with kept asks, keeps); then the owner's plain comment.
    const waiting = () => store.viewRows([uid], true).waitingAsks[uid] ?? null
    const plain = (text: string) => {
      const before = waiting()
      if (keeps) {
        const kept = db.prepare('SELECT ask FROM item_waiting_asks WHERE item_uid = ?').get(uid)
        expect(kept).toBeDefined()
      }
      store.markMailSent(
        store.owedMail(0).mails.flatMap((mail) => mail.changes.map((c) => c.event.id))
      )
      store.ownerComment(uid, text, OWNER, [], NOW, undefined, undefined, true)
      return before
    }
    const last = (count: number) => store.events(uid, 0, 200).slice(-count)
    const mail = () => {
      const { mails } = store.owedMail(0)
      expect(mails).toHaveLength(1)
      return botItemChangeMail(mails[0]!.changes)!.body
    }
    return { store, uid, ask, waiting, plain, last, mail }
  }

  it('hands a prose-only Needs you back to the agent, as nothing waits on an answer', () => {
    const { store, uid, waiting, plain, last, mail } = item()
    store.set(
      uid,
      { status: 'needs_you', comment: 'Stalled: CI is red. Should I wait?' },
      AGENT,
      NOW
    )
    expect(plain('Why are you stalled?')).toBeNull()
    expect(store.get(uid)?.status).toBe('working')
    const [comment, moved] = last(2)
    expect(comment?.data).toEqual({ text: 'Why are you stalled?', plain: true })
    expect(moved?.data).toEqual({ from: 'needs_you', to: 'working' })
    expect(waiting()).toBeNull()
    expect(mail()).toContain(REPLIED)
  })

  it('hands back an item whose ask a comment with its status already answered', () => {
    const { store, uid, ask, plain } = item()
    const asked = ask([HOSTS])
    store.ownerStatus({ uids: [uid], to: 'needs_you', comment: 'Yes' }, OWNER, NOW)
    expect(store.get(uid)).toMatchObject({ status: 'needs_you', questionEvent: asked })
    expect(plain('Anything else?')).toBeNull()
    expect(store.get(uid)?.status).toBe('working')
  })

  it('keeps an open ask waiting, with quick replies or none', () => {
    for (const options of [[{ label: 'Yes' }, { label: 'No' }], []]) {
      const { store, uid, ask, waiting, plain, last } = item()
      const asked = botItemEventId(ask([HOSTS], options))
      expect(plain('Which file are these in?')).toBe(asked)
      expect(store.get(uid)?.status).toBe('needs_you')
      expect(last(1)[0]?.kind).toBe('commented')
      expect(waiting()).toBe(asked)
    }
  })

  it.each(['agent', 'owner'] as const)(
    'keeps an ask still open after a partial answer when the %s moves it to Needs you with no question',
    (by) => {
      const { store, uid, ask, waiting, plain, last, mail } = item()
      const asked = ask([HOSTS, GO])
      store.ownerComment(uid, `${HOSTS} → Yes`, OWNER, [], NOW, undefined, asked)
      expect(store.get(uid)?.status).toBe('working')
      if (by === 'agent') {
        store.set(uid, { status: 'needs_you' }, AGENT, NOW)
      } else {
        store.ownerStatus({ uids: [uid], to: 'needs_you' }, OWNER, NOW)
      }
      expect(store.get(uid)?.questionEvent).toBeNull()
      expect(plain('Which hosts did you mean?')).toBe(botItemEventId(asked))
      expect(store.get(uid)?.status).toBe('needs_you')
      expect(waiting()).toBe(botItemEventId(asked))
      expect(last(1)[0]).toMatchObject({
        kind: 'commented',
        data: { text: 'Which hosts did you mean?', plain: true }
      })
      expect(mail()).not.toContain('moved to In progress')
    }
  )

  it('shows Needs you again when the agent asks again, refusing a write from before the comment', () => {
    const { store, uid, plain } = item()
    store.set(uid, { status: 'needs_you', comment: 'Stalled: CI is red.' }, AGENT, NOW)
    const seen = store.get(uid)!.version
    plain('What is going on?')
    expect(() =>
      store.set(
        uid,
        { status: 'needs_you', comment: 'Still red.', expectedVersion: seen },
        AGENT,
        NOW
      )
    ).toThrow(/changed since you looked/)
    store.set(uid, { status: 'needs_you', comment: 'Still red: rerun it?' }, AGENT, NOW)
    expect(store.get(uid)?.status).toBe('needs_you')
  })

  it("leaves Needs you on the agent's own comment", () => {
    const { store, uid } = item()
    store.set(uid, { status: 'needs_you', comment: 'Stalled: CI is red.' }, AGENT, NOW)
    store.comment(uid, 'Still looking.', AGENT, [], NOW)
    expect(store.get(uid)?.status).toBe('needs_you')
  })
})
