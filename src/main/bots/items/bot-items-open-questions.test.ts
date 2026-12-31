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
import { askedTextOf } from './bot-item-waiting-ask-keep'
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

it('keeps the context and whole question lines in the bounded answer quote', () => {
  const context = `Review the scoped item-mail path. ${'x'.repeat(2_600)}`
  const question = 'Ship it?'
  const asked = askedTextOf({
    ask: { context, questions: [{ prompt: question, options: [{ label: 'Yes' }] }] }
  })
  expect(asked.startsWith('Review the scoped item-mail path.')).toBe(true)
  expect(asked.endsWith(`\n\n${question}`)).toBe(true)
  // `ellipsizeCodeUnits` adds its ellipsis past the 2,500-unit excerpt, as before.
  expect(asked.length).toBeLessThanOrEqual(2_501)
})
