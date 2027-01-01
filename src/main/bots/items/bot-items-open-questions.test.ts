import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import {
  BOT_ITEM_EVENT_KINDS,
  botItemEventId,
  type BotItemEvent
} from '#shared/bots/items/bot-items'
import { botItemActivity } from '#shared/bots/items/bot-item-activity'
import {
  botItemQuestionPairing,
  botItemWaitingLine
} from '#shared/bots/items/bot-item-question-answers'
import { botItemChangeMail } from './bot-items-mail-text'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'

const NOW = 1_800_000_000_000
const AGENT: BotItemBotActor = { kind: 'bot', botId: 'agent', chatId: 'chat' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const HOSTS = 'Use these hostnames?'
const GO = 'Go ahead without a separate OK?'
const MERGE = 'Merge it?'

const stores: BotItemsStore[] = []
// Second connections a test opens on its store's file, closed even when an assertion fails.
const files: DatabaseSync[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function item(path = ':memory:') {
  const store = BotItemsStore.open(path)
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
  const ask = (questions: string[]): number => {
    const options = [{ label: 'Yes' }, { label: 'No' }]
    const asked = { questions: questions.map((prompt) => ({ prompt, options })) }
    store.set(uid, { status: 'needs_you', ask: asked }, AGENT, NOW)
    return store.get(uid)!.questionEvent!
  }
  const comment = (text: string, questionEventId?: number, skipped?: number[]) =>
    store.ownerComment(uid, text, OWNER, [], NOW, undefined, questionEventId, false, [], skipped)
  // What the item's view reads, from the host's item and the events loaded after `after`: the line
  // its comment box replies to, each ask's answers, which ask each reply quotes, and the comments
  // shown waiting.
  const view = (after = 0) => {
    const row = store.get(uid)!
    const waitingAsk = store.viewRows([uid], true).waitingAsks[uid]
    const shown = {
      status: row.status,
      question:
        row.questionEvent === null
          ? null
          : { eventId: botItemEventId(row.questionEvent), text: '' },
      links: [],
      ...(waitingAsk ? { waitingAsk } : {})
    }
    const events = store
      .events(uid, after, 200)
      .map(({ id, kind, actor, data, createdAt }): BotItemEvent => ({
        id: botItemEventId(id),
        kind: BOT_ITEM_EVENT_KINDS.find((known) => known === kind) ?? 'edited',
        actor,
        data,
        at: createdAt
      }))
    const pairing = botItemQuestionPairing(shown, events)
    return {
      replyingTo: botItemWaitingLine(shown, events),
      asks: pairing.questions,
      quotes: pairing.replies,
      waitingComments: botItemActivity(shown, events).flatMap((entry) =>
        entry.kind === 'comment' && entry.waiting ? [entry.event.id] : []
      )
    }
  }
  const lastComment = () =>
    store.events(uid, 0, 200).findLast((event) => event.kind === 'commented')!
  return { store, uid, ask, comment, view, lastComment }
}

const OWNERS = [{ kind: 'owner' as const }]
const inSlack = (userId: string, role: 'owner' | 'member', name?: string) => [
  { kind: 'person' as const, source: 'slack' as const, userId, name, workspaceId: 'T1', role }
]

it('carries the unanswered questions, as asked, into a later set that keeps them', () => {
  const { store, uid, ask, comment, view, lastComment } = item()
  const go = {
    prompt: GO,
    options: [{ label: 'Go', detail: 'Tonight' }, { label: 'Wait' }],
    recommended: 1,
    multi: true
  }
  const merge = { prompt: MERGE, options: [{ label: 'Yes' }] }
  const hosts = { prompt: HOSTS, options: [] }
  const askFirst = { status: 'needs_you' as const, ask: { questions: [hosts, go] } }
  store.set(uid, { ...askFirst, askedFor: OWNERS }, AGENT, NOW)
  const first = store.get(uid)!.questionEvent!
  comment(`${HOSTS} → Yes`, first)
  const askToo = (question: typeof merge) =>
    store.set(
      uid,
      {
        status: 'needs_you',
        ask: { questions: [question] },
        askedFor: OWNERS,
        keepUnanswered: true
      },
      AGENT,
      NOW
    )
  askToo(merge)
  expect(lastComment().data.ask).toEqual({ questions: [go, merge] })
  const second = store.get(uid)!.questionEvent!
  comment(`${GO} → Wait`, second)
  expect(view().replyingTo).toMatchObject({ eventId: botItemEventId(second), line: MERGE })
  // Asked again in the later set, a question is asked once, by its new options.
  const mergeAgain = { prompt: MERGE, options: [{ label: 'Merge now' }] }
  askToo(mergeAgain)
  expect(lastComment().data.ask).toEqual({ questions: [mergeAgain] })
  // Without the flag a later set still replaces it.
  ask([HOSTS])
  expect(lastComment().data.ask).toMatchObject({ questions: [{ prompt: HOSTS }] })
})

const asks = (...prompts: string[]) => ({
  status: 'needs_you' as const,
  ask: { questions: prompts.map((prompt) => ({ prompt, options: [] })) },
  askedFor: OWNERS
})
const IN_THREAD = { askedInConversation: 'thread' }
const PRIVATE = { suppressSlackOriginCard: true as const }

// Kept there, a private question could show in Slack, or an answer miss the thread that asked.
it.each([
  ['privately', PRIVATE, AGENT, {}],
  ['openly, the new ones privately', {}, AGENT, PRIVATE],
  ['in a conversation', IN_THREAD, AGENT, {}],
  ['outside the conversation', {}, AGENT, IN_THREAD],
  ['from another chat', {}, { ...AGENT, chatId: 'other' }, {}]
])('writes nothing when the unanswered questions were asked %s', (_, first, asker, next) => {
  const { store, uid } = item()
  store.set(uid, { ...asks(HOSTS), ...first }, asker, NOW)
  const before = store.events(uid, 0, 200)
  const later = { ...asks(GO), ...next, title: 'New title', keepUnanswered: true }
  expect(() => store.set(uid, later, AGENT, NOW)).toThrow(/not asked in the same place/)
  expect(store.events(uid, 0, 200)).toEqual(before)
  expect(store.get(uid)?.title).toBe('Ship it')
})

it('keeps questions within one conversation, also after a /clear gave it a new session', () => {
  const { store, uid, lastComment } = item()
  store.set(uid, { ...asks(HOSTS), ...IN_THREAD }, AGENT, NOW)
  const cleared = { askedInConversation: 'thread-after-clear' }
  store.set(uid, { ...asks(GO), ...cleared, keepUnanswered: true }, AGENT, NOW)
  expect(lastComment().data).toMatchObject({
    ...cleared,
    ask: { questions: [{ prompt: HOSTS }, { prompt: GO }] }
  })
})

// Else an answer starts work with the rights of someone its question was never asked for.
it.each([
  ['someone else', inSlack('U_DANA', 'member'), GO],
  ['someone else, and are asked again', inSlack('U_DANA', 'member'), HOSTS],
  ['the owner in Slack, not in Orca', inSlack('U_OWNER', 'owner'), GO],
  [
    'a teammate who counts as the owner',
    [{ ...OWNERS[0]!, as: inSlack('U_SOL', 'member')[0]! }],
    GO
  ],
  ['the owner, with others beside them', [{ ...OWNERS[0]!, withOthers: true as const }], GO],
  ["somebody Orca can't name", [{ kind: 'unknown' as const, notOwner: true as const }], GO],
  ['nobody Orca kept', undefined, GO]
])('writes nothing when the unanswered questions were asked for %s', (_, askedFor, later) => {
  const { store, uid } = item()
  store.set(uid, { ...asks(HOSTS), askedFor }, AGENT, NOW)
  const before = [store.events(uid, 0, 200), store.get(uid)]
  expect(() =>
    store.set(uid, { ...asks(later), title: 'New title', keepUnanswered: true }, AGENT, NOW)
  ).toThrow(/no record that .* are for the same people/)
  expect([store.events(uid, 0, 200), store.get(uid)]).toEqual(before)
})

it('writes nothing when one person now counts by an account added by hand', () => {
  const { store, uid } = item()
  const [dana] = inSlack('U_DANA', 'member')
  store.set(uid, { ...asks(HOSTS), askedFor: [dana!] }, AGENT, NOW)
  const before = store.events(uid, 0, 200)
  const added = { askedFor: [{ ...dana!, sharedAccount: 'dana' }], keepUnanswered: true }
  expect(() => store.set(uid, { ...asks(GO), ...added }, AGENT, NOW)).toThrow(/same people/)
  expect(store.events(uid, 0, 200)).toEqual(before)
})

it('keeps questions asked for one person, also under another name', () => {
  const { store, uid, lastComment } = item()
  store.set(uid, { ...asks(HOSTS), askedFor: inSlack('U_DANA', 'member') }, AGENT, NOW)
  const renamed = { askedFor: inSlack('U_DANA', 'member', 'Dana') }
  store.set(uid, { ...asks(GO), ...renamed, keepUnanswered: true }, AGENT, NOW)
  expect(lastComment().data.ask).toMatchObject({ questions: [{ prompt: HOSTS }, { prompt: GO }] })
})

it('writes nothing when the unanswered and the new questions together pass the limit', () => {
  const { store, uid, view } = item()
  store.set(uid, asks(HOSTS, GO, MERGE), AGENT, NOW)
  const first = store.get(uid)!.questionEvent!
  const before = store.events(uid, 0, 200)
  const later = { ...asks('A?', 'B?', 'C?'), title: 'New title', keepUnanswered: true }
  expect(() => store.set(uid, later, AGENT, NOW)).toThrow(/up to 5/)
  expect(store.events(uid, 0, 200)).toEqual(before)
  expect(store.get(uid)?.title).toBe('Ship it')
  expect(view().replyingTo).toMatchObject({ eventId: botItemEventId(first), line: HOSTS })
})

it('keeps a reply naming a replaced set off the later set, even with that set on an earlier page', () => {
  const { store, uid, ask } = item()
  const first = ask([HOSTS, GO])
  const second = ask([MERGE])
  // An older host's recorded answer to the first set, read with only the events after it loaded.
  const loaded: BotItemEvent[] = store
    .events(uid, first, 200)
    .map(({ id, kind, actor, data, createdAt }) => ({
      id: botItemEventId(id),
      kind: BOT_ITEM_EVENT_KINDS.find((known) => known === kind) ?? 'edited',
      actor,
      data,
      at: createdAt
    }))
  loaded.push({
    id: botItemEventId(1_000_000),
    kind: 'commented',
    actor: OWNER,
    data: { text: 'Yes', answers: botItemEventId(first), decisions: [{ pick: 0 }] },
    at: NOW
  })
  const entry = botItemQuestionPairing({ status: 'needs_you' }, loaded).questions.get(
    botItemEventId(second)
  )
  expect(entry).toMatchObject({ waiting: true })
  expect(entry?.answers.map(Boolean)).toEqual([false])
})

it('closes the questions an answer skips, so the set is finished and its mail names them', () => {
  const { store, uid, ask, comment, view, lastComment } = item()
  const asked = ask([HOSTS, GO, MERGE])
  // "send anyway" with only the first answered.
  // A line the answer names is never recorded as skipped.
  comment(`${HOSTS} → Yes`, asked, [0, 1, 2])
  expect(lastComment().data.skipped).toEqual([GO, MERGE])
  expect(store.get(uid)?.status).toBe('working')
  expect(store.viewRows([uid], true).waitingAsks[uid]).toBeUndefined()
  const entry = view().asks.get(botItemEventId(asked))
  expect(entry).toMatchObject({ waiting: false, ended: 'skipped' })
  expect(entry?.answers.map(Boolean)).toEqual([true, false, false])
  expect(view().replyingTo).toBeNull()
  const mail = botItemChangeMail(
    [{ event: lastComment(), item: store.get(uid)! }],
    botWorkChoiceTexts(BOT_WORK_CHOICE_DEFAULTS)
  )
  expect(mail?.body).toContain(
    `[Orca: they skipped the rest of that set, so these questions are closed unanswered: "${GO}", "${MERGE}". If any still matter, re-ask only those with one short --comment line saying what you took from the answers — don't re-ask answered ones.]`
  )
  expect(mail?.body).toContain(
    "A new set replaces earlier unanswered questions: if any still matter, re-ask only those with one short `--comment` line saying what you took from the answers — don't re-ask answered ones."
  )
  // A later comment answers none of them.
  comment('Yes')
  expect(view().asks.get(botItemEventId(asked))?.answers.map(Boolean)).toEqual([true, false, false])
})

it('works out the waiting ask from the events when none is kept or an older Orca wrote after it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-items-'))
  try {
    const path = join(dir, 'items.sqlite')
    const { store, uid, ask, comment } = item(path)
    const first = ask([HOSTS, GO])
    comment(`${HOSTS} → Yes`, first)
    const second = ask([MERGE])
    const kept = store.viewRows([uid], true).waitingAsks[uid]
    expect(kept).toBe(botItemEventId(second))
    const file = new DatabaseSync(path)
    files.push(file)
    file.prepare('DELETE FROM item_waiting_asks').run()
    expect(store.viewRows([uid], true).waitingAsks[uid]).toBe(kept)
    expect(file.prepare('SELECT ask FROM item_waiting_asks').get()).toEqual({ ask: second })
    // Kept by other pairing rules (another build): not trusted, even when no event came since.
    file.prepare("UPDATE item_waiting_asks SET ask = 0, rules = 'another build'").run()
    expect(store.viewRows([uid], true).waitingAsks[uid]).toBe(kept)
    // An older Orca's move by hand, which ends every ask, knows nothing of the kept one.
    const moved = file
      .prepare(
        `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
         VALUES (?, 'status', '{"kind":"owner"}', '{"from":"needs_you","to":"working"}', NULL, 0, ?)`
      )
      .run(uid, NOW)
    file.prepare('UPDATE items SET last_event_id = ?').run(moved.lastInsertRowid)
    expect(store.viewRows([uid], true).waitingAsks[uid]).toBeUndefined()
  } finally {
    files.splice(0).forEach((file) => file.close())
    stores.splice(0).forEach((store) => store.dispose())
    rmSync(dir, { recursive: true, force: true })
  }
})

it('answers as pairing every event does, reading only the events since the kept ask when they ask nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-items-'))
  try {
    const path = join(dir, 'items.sqlite')
    const { store, uid, ask, comment } = item(path)
    const file = new DatabaseSync(path)
    files.push(file)
    const keptAt = (): unknown => file.prepare('SELECT at FROM item_waiting_asks').get()?.at
    const lastEvent = (): unknown =>
      file.prepare('SELECT last_event_id FROM items').get()?.last_event_id
    // What an open answers, then what pairing every event answers once nothing is kept.
    const opened = (): [string | undefined, string | undefined] => {
      const kept = store.viewRows([uid], true).waitingAsks[uid]
      file.prepare('DELETE FROM item_waiting_asks').run()
      return [kept, store.viewRows([uid], true).waitingAsks[uid]]
    }
    expect(opened()).toEqual([undefined, undefined])
    const before = keptAt()
    store.comment(uid, 'Still building.', AGENT, [], NOW)
    expect(store.viewRows([uid], true).waitingAsks[uid]).toBeUndefined()
    expect(keptAt()).toBe(before)
    expect(opened()).toEqual([undefined, undefined])
    const asked = ask([MERGE])
    expect(store.viewRows([uid], true).waitingAsks[uid]).toBe(botItemEventId(asked))
    expect(keptAt()).toBe(lastEvent())
    expect(opened()).toEqual([botItemEventId(asked), botItemEventId(asked)])
    const waiting = keptAt()
    store.comment(uid, 'Waiting on you.', AGENT, [], NOW)
    expect(store.viewRows([uid], true).waitingAsks[uid]).toBe(botItemEventId(asked))
    expect(keptAt()).toBe(waiting)
    expect(opened()).toEqual([botItemEventId(asked), botItemEventId(asked)])
    comment('Yes', asked)
    expect(opened()).toEqual([undefined, undefined])
  } finally {
    files.splice(0).forEach((file) => file.close())
    stores.splice(0).forEach((store) => store.dispose())
    rmSync(dir, { recursive: true, force: true })
  }
})
