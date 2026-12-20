import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import {
  BOT_ITEM_EVENT_KINDS,
  botItemEventId,
  type BotItemEvent
} from '../../shared/bots/bot-items'
import { botItemActivity } from '../../shared/bots/bot-item-activity'
import {
  botItemQuestionPairing,
  botItemWaitingLine
} from '../../shared/bots/bot-item-question-answers'
import { waitingAskChange } from './bot-item-waiting-ask-keep'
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

it('offers no reply target for a Needs you comment that asks nothing after the questions were answered', () => {
  const { store, uid, ask, comment, view } = item()
  const asked = ask([HOSTS, GO])
  // The held answers post together.
  comment(`${HOSTS} → Yes\n${GO} → No`, asked)
  expect(store.get(uid)?.status).toBe('working')
  store.set(
    uid,
    { status: 'needs_you', comment: 'Got it. Only the hostname question is left.' },
    AGENT,
    NOW
  )
  expect(view().replyingTo).toBeNull()
})

it('replaces an earlier set of questions when a later set is asked', () => {
  const { store, uid, ask, comment, view } = item()
  const first = ask([HOSTS, GO])
  // Answered before the later set: it stands.
  comment(`${HOSTS} → Yes`, first)
  const second = ask([MERGE])
  const { asks, replyingTo, waitingComments } = view()
  expect(asks.get(botItemEventId(first))).toMatchObject({ waiting: false, ended: 'replaced' })
  expect(asks.get(botItemEventId(first))?.answers.map(Boolean)).toEqual([true, false])
  expect(asks.get(botItemEventId(second))).toMatchObject({ waiting: true, ended: null })
  expect(replyingTo).toMatchObject({ eventId: botItemEventId(second), line: MERGE })
  expect(waitingComments).toEqual([botItemEventId(second)])
  expect(store.viewRows([uid], true).waitingAsks[uid]).toBe(botItemEventId(second))
  // A reply to the replaced set is refused.
  expect(() => comment(`${GO} → No`, first)).toThrow(/new question/)
  // Words that name no question go to the later set.
  comment('Yes')
  expect(view().asks.get(botItemEventId(first))?.answers.map(Boolean)).toEqual([true, false])
  expect(view().asks.get(botItemEventId(second))?.answers.every(Boolean)).toBe(true)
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
  const mail = botItemChangeMail([{ event: lastComment(), item: store.get(uid)! }])
  expect(mail?.body).toContain(
    `[Orca: they skipped the rest of that set, so these questions are closed unanswered: "${GO}", "${MERGE}". If one still matters, ask it again in a new set.]`
  )
  // A later comment answers none of them.
  comment('Yes')
  expect(view().asks.get(botItemEventId(asked))?.answers.map(Boolean)).toEqual([true, false, false])
})

it('never skips a line an earlier comment or the answer itself answered', () => {
  const { ask, comment, lastComment, store, uid } = item()
  const asked = ask([HOSTS, GO, MERGE])
  // Another device answered the second line first; this one's "send anyway" still lists it.
  comment(`${GO} → No`, asked)
  // Words that name no line answer the first open one by order.
  comment('Yes', asked, [0, 1, 2])
  expect(lastComment().data.skipped).toEqual([MERGE])
  const mail = botItemChangeMail([{ event: lastComment(), item: store.get(uid)! }])
  expect(mail?.body).toContain(
    `so this question is closed unanswered: "${MERGE}". If it still matters, ask it again in a new set.]`
  )
  // Every line answered: nothing is skipped.
  const second = ask([HOSTS, GO])
  comment(`${HOSTS} → Yes`, second)
  comment(`${GO} → No`, second, [0, 1])
  expect(lastComment().data.skipped).toBeUndefined()
})

// Send anyway reads only the events from its ask on, plus earlier asks: their lines still decide it.
it('skips the same lines when a comment answers an earlier set after a later one was asked', () => {
  const { ask, comment, lastComment } = item()
  ask([HOSTS])
  const second = ask([GO, MERGE])
  // Answers the earlier set's line, so it takes none of the later set's lines by order.
  comment(`${HOSTS} → Yes`)
  comment(`${MERGE} → Yes`, second, [0, 1])
  expect(lastComment().data.skipped).toEqual([GO])
})

it('holds the latest set until every question in it is answered', () => {
  const { store, uid, ask, comment, view } = item()
  ask([MERGE])
  const second = ask([HOSTS, GO])
  comment(`${HOSTS} → Yes`, second)
  expect(view().replyingTo).toMatchObject({ eventId: botItemEventId(second), line: GO })
  comment(`${GO} → No`, second)
  expect(view().replyingTo).toBeNull()
  expect(view().asks.get(botItemEventId(second))?.answers.every(Boolean)).toBe(true)
  expect(store.get(uid)?.status).toBe('working')
})

it('never replies to a replaced question after a Needs you comment that asks nothing', () => {
  const { store, uid, ask, comment, view } = item()
  const first = ask([HOSTS, GO])
  comment(`${HOSTS} → Yes`, first)
  const second = ask([MERGE])
  comment('Yes', second)
  store.set(uid, { status: 'needs_you', comment: 'Only one question is left.' }, AGENT, NOW)
  expect(view().replyingTo).toBeNull()
  expect(store.viewRows([uid], true).waitingAsks[uid]).toBeUndefined()
})

it('ends the open set when the item is moved by hand', () => {
  const { store, uid, ask, comment, view } = item()
  const asked = ask([HOSTS, GO])
  comment(`${HOSTS} → Yes`, asked)
  expect(view().replyingTo?.line).toBe(GO)
  store.ownerStatus({ uids: [uid], to: 'planned' }, OWNER, NOW)
  expect(view().replyingTo).toBeNull()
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

it('passes over only events that pair nothing, and keeps "none" only past events that cannot ask', () => {
  const { store, uid, ask, comment } = item()
  const views = (): BotItemEvent[] =>
    store.events(uid, 0, 200).map(({ id, kind, actor, data, createdAt }) => ({
      id: botItemEventId(id),
      kind: BOT_ITEM_EVENT_KINDS.find((known) => known === kind) ?? 'edited',
      actor,
      data,
      at: createdAt
    }))
  const waitingOf = (events: readonly BotItemEvent[]): string | undefined =>
    [...botItemQuestionPairing({ status: 'working' }, events).questions].find(
      ([, entry]) => entry.waiting
    )?.[0]
  const event = (
    kind: BotItemEvent['kind'],
    actor: BotItemEvent['actor'],
    data: Record<string, unknown>
  ): BotItemEvent => ({ id: botItemEventId(1_000_000), kind, actor, data, at: NOW })
  const first = ask([HOSTS, GO])
  comment(`${HOSTS} → Yes`, first)
  const second = ask([MERGE])
  const waiting = views()
  expect(waitingOf(waiting)).toBe(botItemEventId(second))
  const ignored = [
    ...BOT_ITEM_EVENT_KINDS.filter((kind) => kind !== 'commented' && kind !== 'status').map(
      (kind) => event(kind, AGENT, {})
    ),
    event('commented', AGENT, { text: 'Still building.' }),
    event('status', AGENT, { from: 'working', to: 'needs_you' })
  ]
  for (const passed of ignored) {
    expect(waitingAskChange(passed.kind, passed.actor, passed.data)).toBeNull()
    expect(waitingOf([...waiting, passed])).toBe(waitingOf(waiting))
  }
  store.set(uid, { status: 'working' }, AGENT, NOW)
  const none = views()
  expect(waitingOf(none)).toBeUndefined()
  const answering = [
    event('commented', OWNER, { text: 'Yes' }),
    event('status', OWNER, { from: 'working', to: 'done' }),
    event('status', AGENT, { from: 'needs_you', to: 'working', cause: 'answer' })
  ]
  for (const passed of answering) {
    expect(waitingAskChange(passed.kind, passed.actor, passed.data)).toBe('answers')
    expect(waitingOf([...none, passed])).toBeUndefined()
  }
})

it('treats re-posting an identical open ask as a no-op so an in-flight answer to the original id still applies', () => {
  const { store, uid, comment, view } = item()
  const askPayload = {
    context: 'Need a quick call before merging.',
    questions: [
      {
        prompt: HOSTS,
        options: [{ label: 'Yes', detail: 'Use staging hosts' }, { label: 'No' }],
        recommended: 0
      },
      { prompt: GO, options: [{ label: 'Go ahead' }, { label: 'Wait' }], multi: true }
    ]
  }
  const first = store.set(uid, { status: 'needs_you', ask: askPayload }, AGENT, NOW)
  const originalAskId = store.get(uid)!.questionEvent!
  const beforeVersion = store.get(uid)!.version
  const beforeEvents = store.events(uid, 0, 200)
  expect(first.askAlreadyOpen).toBeUndefined()

  // Re-posting the exact same ask (including whitespace differences trimmed by schema) is a no-op.
  const duplicate = store.set(
    uid,
    {
      status: 'needs_you',
      ask: {
        ...askPayload,
        context: `  ${askPayload.context}  `,
        questions: askPayload.questions.map((q) => ({ ...q, prompt: ` ${q.prompt} ` }))
      }
    },
    AGENT,
    NOW + 1_000
  )
  expect(duplicate).toEqual({ uid, eventId: null, unchanged: true, askAlreadyOpen: true })
  expect(store.get(uid)).toMatchObject({
    status: 'needs_you',
    questionEvent: originalAskId,
    version: beforeVersion
  })
  expect(store.events(uid, 0, 200)).toEqual(beforeEvents)
  expect(store.viewRows([uid], true).waitingAsks[uid]).toBe(botItemEventId(originalAskId))

  // Editing another field alongside the identical ask still saves the field edit and keeps the ask id.
  const withTitle = store.set(
    uid,
    { title: 'Ship it today', status: 'needs_you', ask: askPayload },
    AGENT,
    NOW + 2_000
  )
  expect(withTitle.askAlreadyOpen).toBe(true)
  expect(withTitle.eventId).not.toBeNull()
  expect(store.get(uid)).toMatchObject({
    title: 'Ship it today',
    status: 'needs_you',
    questionEvent: originalAskId
  })

  // An in-flight answer targeting the original ask id still applies cleanly.
  comment(`${HOSTS} → Yes\n${GO} → Go ahead`, originalAskId)
  expect(store.get(uid)?.status).toBe('working')
  expect(view().asks.get(botItemEventId(originalAskId))?.answers.every(Boolean)).toBe(true)

  // Once answered (no longer open), posting the same ask again creates a new ask.
  const reopened = store.set(uid, { status: 'needs_you', ask: askPayload }, AGENT, NOW + 3_000)
  expect(reopened.unchanged).toBeUndefined()
  expect(reopened.askAlreadyOpen).toBeUndefined()
  expect(store.get(uid)?.questionEvent).not.toBe(originalAskId)
})

it('treats an identical open ask as a no-op for pre-existing items without kept waiting-ask rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-items-'))
  try {
    const path = join(dir, 'items.sqlite')
    const { store, uid, comment } = item(path)
    const askPayload = {
      questions: [{ prompt: MERGE, options: [{ label: 'Yes' }, { label: 'No' }] }]
    }
    store.set(uid, { status: 'needs_you', ask: askPayload }, AGENT, NOW)
    const originalAskId = store.get(uid)!.questionEvent!
    const file = new DatabaseSync(path)
    files.push(file)
    // Simulate an item written before kept waiting asks existed.
    file.prepare('DELETE FROM item_waiting_asks').run()

    const duplicate = store.set(uid, { status: 'needs_you', ask: askPayload }, AGENT, NOW + 1_000)
    expect(duplicate).toEqual({ uid, eventId: null, unchanged: true, askAlreadyOpen: true })
    expect(store.get(uid)?.questionEvent).toBe(originalAskId)

    comment('Yes', originalAskId)
    expect(store.get(uid)?.status).toBe('working')
  } finally {
    files.splice(0).forEach((file) => file.close())
    stores.splice(0).forEach((store) => store.dispose())
    rmSync(dir, { recursive: true, force: true })
  }
})

it('still replaces an open ask when question text, options, detail, recommendation, multi, or context changes', () => {
  const { store, uid, comment, view } = item()
  const base = {
    context: 'Initial context',
    questions: [
      {
        prompt: MERGE,
        options: [{ label: 'Yes', detail: 'Merge now' }, { label: 'No' }],
        recommended: 0
      }
    ]
  }
  const variants = [
    { ...base, context: 'Updated context' },
    { ...base, questions: [{ ...base.questions[0]!, prompt: 'Merge after CI?' }] },
    {
      ...base,
      questions: [
        {
          ...base.questions[0]!,
          options: [{ label: 'Ship', detail: 'Merge now' }, { label: 'No' }]
        }
      ]
    },
    {
      ...base,
      questions: [
        {
          ...base.questions[0]!,
          options: [{ label: 'Yes', detail: 'Merge tomorrow' }, { label: 'No' }]
        }
      ]
    },
    { ...base, questions: [{ ...base.questions[0]!, recommended: 1 }] },
    { ...base, questions: [{ ...base.questions[0]!, multi: true }] }
  ]
  store.set(uid, { status: 'needs_you', ask: base }, AGENT, NOW)
  let previousId = store.get(uid)!.questionEvent!

  for (const variant of variants) {
    const out = store.set(uid, { status: 'needs_you', ask: variant }, AGENT, NOW)
    const nextId = store.get(uid)!.questionEvent!
    expect(out.unchanged).toBeUndefined()
    expect(out.askAlreadyOpen).toBeUndefined()
    expect(nextId).not.toBe(previousId)
    expect(view().asks.get(botItemEventId(previousId))).toMatchObject({
      waiting: false,
      ended: 'replaced'
    })
    expect(() => comment('Yes', previousId)).toThrow(/new question/)
    previousId = nextId
  }
})

it('replaces an identical open ask when delivery metadata, sender chat, or status note changes', () => {
  const { store, uid } = item()
  const askPayload = {
    questions: [{ prompt: MERGE, options: [{ label: 'Yes' }, { label: 'No' }] }]
  }
  const otherChat: BotItemBotActor = { ...AGENT, chatId: 'other-chat' }

  store.set(uid, { status: 'needs_you', ask: askPayload }, AGENT, NOW)
  const firstId = store.get(uid)!.questionEvent!

  // Flipping suppressSlackOriginCard to true replaces the open ask.
  const suppressed = store.set(
    uid,
    { status: 'needs_you', ask: askPayload, suppressSlackOriginCard: true },
    AGENT,
    NOW + 1_000
  )
  const suppressedId = store.get(uid)!.questionEvent!
  expect(suppressed.askAlreadyOpen).toBeUndefined()
  expect(suppressedId).not.toBe(firstId)

  // Re-posting with the same suppression flag is still a no-op.
  expect(
    store.set(
      uid,
      { status: 'needs_you', ask: askPayload, suppressSlackOriginCard: true },
      AGENT,
      NOW + 1_500
    )
  ).toEqual({ uid, eventId: null, unchanged: true, askAlreadyOpen: true })

  // Flipping suppressSlackOriginCard back to false replaces the ask so it becomes eligible again.
  const eligible = store.set(uid, { status: 'needs_you', ask: askPayload }, AGENT, NOW + 2_000)
  const eligibleId = store.get(uid)!.questionEvent!
  expect(eligible.askAlreadyOpen).toBeUndefined()
  expect(eligibleId).not.toBe(suppressedId)

  // Re-posting from another chat replaces so chat routing and Slack eligibility stay accurate.
  const fromOther = store.set(uid, { status: 'needs_you', ask: askPayload }, otherChat, NOW + 3_000)
  const fromOtherId = store.get(uid)!.questionEvent!
  expect(fromOther.askAlreadyOpen).toBeUndefined()
  expect(fromOtherId).not.toBe(eligibleId)

  // Carrying a visible status note replaces instead of silently dropping the note.
  const withNote = store.set(
    uid,
    { status: 'needs_you', ask: askPayload, note: 'Need this before 5pm' },
    otherChat,
    NOW + 4_000
  )
  expect(withNote.askAlreadyOpen).toBeUndefined()
  expect(store.get(uid)!.questionEvent).not.toBe(fromOtherId)
})
