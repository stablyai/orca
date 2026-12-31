// Making an item and changing its fields or status. A Needs you comment is the question.
// Any other status clears that question. A closed item reopens here.
import { randomUUID } from 'node:crypto'
import type SyncDatabase from '../../sqlite/sync-database'
import { BOT_ITEM_LIMITS, isOpenBotItemStatus } from '../../../shared/bots/items/bot-items'
import { BotItemError } from './bot-item-error'
import { botItemStillAsks } from './bot-item-still-asks'
import {
  assertBotItemAddable,
  assertBotItemCloseForceArgs,
  assertBotItemText,
  assertCheckedLinksUnchanged,
  botItemCommentData,
  botItemWaitText,
  linkWords,
  resolveBotItemCloseFields,
  uniqueBotItemLinks,
  mailsItemChat,
  type BotItemAddInput,
  type BotItemBotActor,
  type BotItemOwnerActor,
  type BotItemSetInput,
  type BotItemWriteOutcome
} from './bot-items-input'
import type { BotItemRecord } from './bot-items-schema'
import type { BotItemsTables } from './bot-items-tables'
import type { BotItemSteps } from './bot-item-steps'
import type { BotItemTransactions } from './bot-item-transactions'

type TextField = 'title' | 'description' | 'doneMeans'

export type BotItemOwnerEditInput = {
  title: string
  /** The owner bot that passed the caller's scope check; a move to another bot refuses the write. */
  expectedOwnerBotId: string
  expectedVersion?: number
}

const WAIT_WORDS = {
  missing: "--status waiting needs --note '<what it waits on>'.",
  tooLong: `Keep the wait to one line (up to ${BOT_ITEM_LIMITS.wait} characters); put details in --comment.`
}

const CORRECTION_LOOKBACK = 20

export class BotItemsEdits {
  constructor(
    private readonly db: SyncDatabase,
    private readonly tables: Pick<
      BotItemsTables,
      'events' | 'eventsBefore' | 'links' | 'requireItem' | 'requireOwnerWrite' | 'waitText'
    >,
    private readonly transactions: Pick<
      BotItemTransactions,
      'appendEvent' | 'openQuestions' | 'run'
    >,
    private readonly steps: Pick<BotItemSteps, 'insertLinks' | 'moveToWait' | 'writeStatus'>
  ) {}

  add(input: BotItemAddInput, actor: BotItemBotActor, now = Date.now()): BotItemWriteOutcome {
    const links = uniqueBotItemLinks(input.links)
    assertBotItemAddable({ ...input, links })
    return this.transactions.run(() => this.insertItem({ ...input, links }, actor, now))
  }

  private insertItem(
    input: BotItemAddInput,
    actor: BotItemBotActor,
    now: number
  ): BotItemWriteOutcome {
    const uid = input.uid ?? randomUUID()
    const next = this.db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS next FROM items').get()
    this.db
      .prepare(
        `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, made_by, acts_for_accounts,
           title, description, done_means, status, version, last_event_id, last_activity_at,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`
      )
      .run(
        uid,
        Number(next?.next ?? 1),
        input.ownerBotId,
        input.chatId,
        JSON.stringify(input.source),
        input.madeBy ? JSON.stringify(input.madeBy) : null,
        input.actsForAccounts
          ? JSON.stringify([...new Set(input.actsForAccounts)].toSorted())
          : null,
        input.title,
        input.description ?? null,
        input.doneMeans ?? null,
        input.status,
        now,
        now,
        now
      )
    const eventId = this.transactions.appendEvent(
      uid,
      'made',
      actor,
      {
        title: input.title,
        status: input.status,
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.doneMeans !== undefined ? { doneMeans: input.doneMeans } : {}),
        ...(input.links.length > 0 ? { links: input.links.map(linkWords) } : {}),
        ...(input.startedIn ? { startedIn: input.startedIn } : {}),
        ...(input.slackOrigin ? { slackOrigin: input.slackOrigin } : {}),
        ...(input.actsFor ? { actsFor: input.actsFor } : {}),
        ...(input.workIsFor ? { workIsFor: input.workIsFor } : {})
      },
      false,
      now
    )
    this.steps.insertLinks(uid, input.links, eventId)
    return { uid, eventId, created: true }
  }

  set(
    uid: string,
    changes: BotItemSetInput,
    actor: BotItemBotActor,
    now = Date.now()
  ): BotItemWriteOutcome {
    assertBotItemSetInput(changes)
    return this.transactions.run(() => this.applySet(uid, changes, actor, now))
  }

  /** The owner's rename: same field diff and `edited` event as `set`, with no status move. Closed items
   *  are included: a rename changes no state. */
  ownerEdit(
    uid: string,
    input: BotItemOwnerEditInput,
    actor: BotItemOwnerActor,
    now = Date.now()
  ): BotItemWriteOutcome {
    assertBotItemText('title', input.title)
    if (!input.title.trim()) {
      throw new BotItemError('invalid_argument', 'An item needs a title.')
    }
    return this.transactions.run(() => {
      const item = this.tables.requireItem(uid)
      if (item.ownerBotId !== input.expectedOwnerBotId) {
        throw new BotItemError('not_found', `No item ${item.number}.`)
      }
      assertBotItemVersion(item, input.expectedVersion)
      if (item.title === input.title) {
        return { uid, eventId: null, unchanged: true }
      }
      const fields = { title: { from: item.title, to: input.title } }
      this.writeFields(item, fields)
      const eventId = this.transactions.appendEvent(uid, 'edited', actor, { fields }, true, now)
      return { uid, eventId }
    })
  }

  private applySet(
    uid: string,
    changes: BotItemSetInput,
    actor: BotItemBotActor,
    now: number
  ): BotItemWriteOutcome {
    const item = this.tables.requireItem(uid)
    this.tables.requireOwnerWrite(item, actor, changes.status)
    assertBotItemVersion(item, changes.expectedVersion)
    const waitNote =
      changes.status === 'waiting' ? botItemWaitText(changes.note, WAIT_WORDS) : undefined
    if (waitNote !== undefined && item.status === 'needs_you') {
      const open = this.transactions.openQuestions(item)
      if (open.length > 0 || !this.canCorrectEmptyNeedsYou(item, actor)) {
        throw new BotItemError('invalid_argument', botItemStillAsks(this.tables, item, open))
      }
    }
    const baseMail = mailsItemChat(item, actor)
    const fields: Partial<Record<TextField, { from: string | null; to: string | null }>> = {}
    for (const field of ['title', 'description', 'doneMeans'] as const) {
      const value = changes[field]
      // An empty description or done-means clears it; a title is never empty.
      const to = value === undefined ? undefined : value === '' && field !== 'title' ? null : value
      if (to !== undefined && to !== item[field]) {
        fields[field] = { from: item[field], to }
      }
    }
    const edited = Object.keys(fields).length > 0
    const commentText = changes.comment?.trim() ? changes.comment : undefined
    const images = changes.images?.length ? { images: changes.images } : {}
    const commentData =
      commentText !== undefined || changes.ask
        ? {
            ...botItemCommentData(commentText, changes.ask),
            ...images,
            ...(changes.ask && changes.askedInConversation
              ? { askedInConversation: changes.askedInConversation }
              : {}),
            ...(changes.askedFor ? { askedFor: changes.askedFor } : {}),
            ...(changes.ask && changes.chatQuestion ? { chatQuestion: changes.chatQuestion } : {}),
            ...(changes.suppressSlackOriginCard ? { suppressSlackOriginCard: true as const } : {})
          }
        : undefined
    // Asking again while already Needs you is a new question, and Waiting on something new a new wait;
    // the same status with nothing new is no change.
    const status =
      changes.status !== undefined &&
      (changes.status !== item.status ||
        (changes.status === 'needs_you' && commentData !== undefined) ||
        (waitNote !== undefined && waitNote !== this.tables.waitText(item)))
        ? changes.status
        : undefined
    if (!edited && status === undefined && commentData === undefined) {
      return { uid, eventId: null, unchanged: true }
    }
    const passiveRepeatedWait =
      item.status === 'waiting' && status === 'waiting' && !edited && commentData === undefined
    const mail = baseMail && !passiveRepeatedWait
    const closing = status === 'done' || status === 'canceled'
    if (closing) {
      assertCheckedLinksUnchanged(item, this.tables.links(item.uid), changes.checkedLinks)
    }
    const { closeNote, forceReason } = closing
      ? resolveBotItemCloseFields({
          to: status,
          note: changes.note,
          reason: changes.reason,
          force: changes.force
        })
      : { closeNote: null, forceReason: undefined }
    const moveNote = closing ? closeNote : edited ? null : (changes.note ?? null)
    const move = (question: number | null) => {
      if (waitNote !== undefined) {
        return this.steps.moveToWait(item, waitNote, actor, mail, now)
      }
      this.steps.writeStatus(uid, status!, question, actor, now, closing ? closeNote : null)
      const data = {
        from: item.status,
        to: status,
        ...(moveNote ? { note: moveNote } : {}),
        ...(closing && changes.force ? { forced: true } : {}),
        ...(forceReason ? { forceReason } : {}),
        ...(closing && changes.closedFor ? { actsFor: changes.closedFor } : {})
      }
      return this.transactions.appendEvent(uid, 'status', actor, data, mail, now)
    }
    // A reopen comes first, so the edits it allows read after it.
    const reopening = status !== undefined && !isOpenBotItemStatus(item.status)
    let eventId: number | null = reopening ? move(null) : null
    if (edited) {
      this.writeFields(item, fields)
      const note =
        changes.note && status !== 'done' && waitNote === undefined ? { note: changes.note } : {}
      eventId = this.transactions.appendEvent(uid, 'edited', actor, { fields, ...note }, mail, now)
    }
    const comment =
      commentData === undefined
        ? null
        : this.transactions.appendEvent(uid, 'commented', actor, commentData, mail, now)
    eventId = comment ?? eventId
    if (reopening && status === 'needs_you' && comment !== null) {
      // Reopening wrote the status event first; bind the real comment before intent evaluation.
      this.db.prepare('UPDATE items SET question_event = ? WHERE uid = ?').run(comment, uid)
    }
    if (status !== undefined && !reopening) {
      eventId = move(comment)
    }
    const asked = status === 'needs_you' && item.status !== 'needs_you'
    const plain = changes.status === 'needs_you' && !changes.ask
    const open = plain ? this.transactions.openQuestions(item) : []
    const advice = open.length > 0 && {
      codes: ['still_asks'],
      tip: botItemStillAsks(this.tables, this.tables.requireItem(uid), open)
    }
    return { uid, eventId, ...(asked ? { asked: true as const } : {}), ...(advice && { advice }) }
  }

  // A bot can correct its own bare status change. A plain comment can itself ask a question,
  // and the owner can mark an item Needs you without writing anything.
  private canCorrectEmptyNeedsYou(item: BotItemRecord, actor: BotItemBotActor): boolean {
    if (item.questionEvent !== null) {
      return false
    }
    const recent = this.tables
      .eventsBefore(item.uid, 0, CORRECTION_LOOKBACK)
      .filter((event) => event.kind !== 'unsnoozed')
    const latest = recent.findLastIndex(({ kind }) => kind === 'status')
    const last = recent[latest]
    const since = recent
      .slice(0, Math.max(latest, 0))
      .findLastIndex(({ kind }) => kind === 'status' || kind === 'made')
    // Anything else the bot wrote since the status before may be the question; too far back to see counts too.
    const mayAsk =
      since === -1 ||
      recent
        .slice(since + 1)
        .some(
          ({ kind, actor: by, data }) =>
            (kind === 'commented' && by.kind === 'bot') ||
            (kind === 'edited' && data.note !== undefined)
        )
    return (
      !mayAsk &&
      last?.kind === 'status' &&
      last.data.to === 'needs_you' &&
      last.data.note === undefined &&
      last.actor.kind === 'bot' &&
      last.actor.botId === actor.botId &&
      last.actor.chatId === actor.chatId
    )
  }

  private writeFields(
    item: BotItemRecord,
    fields: Partial<Record<TextField, { to: string | null }>>
  ): void {
    const value = (field: TextField) => (fields[field] ? fields[field].to : item[field])
    this.db
      .prepare('UPDATE items SET title = ?, description = ?, done_means = ? WHERE uid = ?')
      .run(value('title') ?? item.title, value('description'), value('doneMeans'), item.uid)
  }
}

export function assertBotItemVersion(
  item: BotItemRecord,
  expectedVersion: number | undefined
): void {
  if (expectedVersion !== undefined && item.version !== expectedVersion) {
    throw new BotItemError(
      'item_changed',
      `Item ${item.number} changed since you looked. Read it with \`orca bot item show ${item.number}\` and decide whether your update still applies.`
    )
  }
}

/** What `set` refuses from its input alone, before reading the item. */
export function assertBotItemSetInput(changes: BotItemSetInput): void {
  assertBotItemText('title', changes.title)
  assertBotItemText('description', changes.description)
  assertBotItemText('doneMeans', changes.doneMeans)
  assertBotItemText('note', changes.note)
  assertBotItemText('note', changes.reason)
  assertBotItemText('text', changes.comment)
  if (changes.force && changes.status !== 'done' && changes.status !== 'canceled') {
    throw new BotItemError(
      'invalid_argument',
      '--force goes with --status done or --status canceled.'
    )
  }
  if (changes.status === 'done' || changes.status === 'canceled') {
    assertBotItemCloseForceArgs({
      to: changes.status,
      note: changes.note,
      reason: changes.reason,
      force: changes.force
    })
  } else if (changes.reason !== undefined) {
    throw new BotItemError(
      'invalid_argument',
      '--reason goes with --status canceled, or with --status done --force.'
    )
  }
  if (changes.status === 'waiting') {
    botItemWaitText(changes.note, WAIT_WORDS)
  }
  if (changes.ask !== undefined && changes.status !== 'needs_you') {
    throw new BotItemError('invalid_argument', '--ask goes with --status needs-you.')
  }
  if (changes.comment !== undefined && changes.status === undefined) {
    throw new BotItemError(
      'invalid_argument',
      '--comment goes with --status; otherwise use `orca bot item comment`.'
    )
  }
  if (changes.title !== undefined && !changes.title.trim()) {
    throw new BotItemError('invalid_argument', 'An item needs a title.')
  }
}
