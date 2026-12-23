// Making an item and changing its fields or status. A status move can carry a comment (Needs you
// must: it is the question); any other status clears that question. A closed item reopens here.
import { randomUUID } from 'node:crypto'
import { BOT_ITEM_LIMITS, isOpenBotItemStatus } from '../../shared/bots/bot-items'
import { BotItemError } from './bot-item-error'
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
  type BotItemSetInput,
  type BotItemWriteOutcome
} from './bot-items-input'
import { BotItemsReads } from './bot-items-reads'
import { rebindOpenChatBotItems } from './bot-items-open-chat-read'
import { chatMoveEventData } from './bot-items-rows'
import type { BotItemRecord, BotItemSource } from './bot-items-schema'

type TextField = 'title' | 'description' | 'doneMeans'

const WAIT_WORDS = {
  missing: "--status waiting needs --note '<what it waits on>'.",
  tooLong: `Keep the wait to one line (up to ${BOT_ITEM_LIMITS.wait} characters); put details in --comment.`
}

export class BotItemsEdits extends BotItemsReads {
  add(input: BotItemAddInput, actor: BotItemBotActor, now = Date.now()): BotItemWriteOutcome {
    const links = uniqueBotItemLinks(input.links)
    assertBotItemAddable({ ...input, links })
    return this.transaction(() => this.insertItem({ ...input, links }, actor, now))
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
    const eventId = this.appendEvent(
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
        ...(input.actsFor ? { actsFor: input.actsFor } : {})
      },
      false,
      now
    )
    this.insertLinks(uid, input.links, eventId)
    return { uid, eventId, created: true }
  }

  set(
    uid: string,
    changes: BotItemSetInput,
    actor: BotItemBotActor,
    now = Date.now()
  ): BotItemWriteOutcome {
    assertBotItemSetInput(changes)
    return this.transaction(() => this.applySet(uid, changes, actor, now))
  }

  private applySet(
    uid: string,
    changes: BotItemSetInput,
    actor: BotItemBotActor,
    now: number
  ): BotItemWriteOutcome {
    const item = this.requireItem(uid)
    this.requireOwnerWrite(item, actor, changes.status)
    assertBotItemVersion(item, changes.expectedVersion)
    const waitNote =
      changes.status === 'waiting' ? botItemWaitText(changes.note, WAIT_WORDS) : undefined
    // The owner's open question never hides behind a quieter status.
    if (waitNote !== undefined && item.status === 'needs_you') {
      throw new BotItemError(
        'invalid_argument',
        `Item ${item.number} waits on your owner's answer. It stays Needs you; put the wait in a comment.`
      )
    }
    const nextChat = changes.chat && changes.chat.chatId !== item.chatId ? changes.chat : undefined
    const baseMail = mailsItemChat(nextChat ? { ...item, chatId: nextChat.chatId } : item, actor)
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
        (waitNote !== undefined && waitNote !== this.waitText(item)))
        ? changes.status
        : undefined
    if (!edited && !nextChat && status === undefined && commentData === undefined) {
      return { uid, eventId: null, unchanged: true }
    }
    const passiveRepeatedWait =
      item.status === 'waiting' &&
      status === 'waiting' &&
      !edited &&
      !nextChat &&
      commentData === undefined
    const mail = baseMail && !passiveRepeatedWait
    const closing = status === 'done' || status === 'canceled'
    if (closing) {
      assertCheckedLinksUnchanged(item, this.links(item.uid), changes.checkedLinks)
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
        return this.moveToWait(item, waitNote, actor, mail, now)
      }
      this.writeStatus(uid, status!, question, actor, now, closing ? closeNote : null)
      const data = {
        from: item.status,
        to: status,
        ...(moveNote ? { note: moveNote } : {}),
        ...(closing && changes.force ? { forced: true } : {}),
        ...(forceReason ? { forceReason } : {}),
        ...(closing && changes.closedFor ? { actsFor: changes.closedFor } : {})
      }
      return this.appendEvent(uid, 'status', actor, data, mail, now)
    }
    if (nextChat) {
      if (item.reassignEvent !== null) {
        this.db
          .prepare(`UPDATE item_events SET mail = 'sent' WHERE id = ? AND mail = 'owed'`)
          .run(item.reassignEvent)
      }
      this.db
        .prepare('UPDATE items SET chat_id = ?, source = ?, reassign_event = NULL WHERE uid = ?')
        .run(nextChat.chatId, JSON.stringify(nextChat.source), uid)
    }
    // A reopen comes first, so the edits it allows read after it.
    const reopening = status !== undefined && !isOpenBotItemStatus(item.status)
    let eventId: number | null = reopening ? move(null) : null
    if (nextChat) {
      const moveEventId = this.appendEvent(
        uid,
        'reassigned',
        actor,
        chatMoveEventData(item, nextChat),
        mail,
        now
      )
      if (mail) {
        this.db.prepare('UPDATE items SET reassign_event = ? WHERE uid = ?').run(moveEventId, uid)
      }
      eventId = moveEventId
    }
    if (edited) {
      this.writeFields(item, fields)
      const note =
        changes.note && status !== 'done' && waitNote === undefined ? { note: changes.note } : {}
      eventId = this.appendEvent(uid, 'edited', actor, { fields, ...note }, mail, now)
    }
    const comment =
      commentData === undefined
        ? null
        : this.appendEvent(uid, 'commented', actor, commentData, mail, now)
    eventId = comment ?? eventId
    if (reopening && status === 'needs_you' && comment !== null) {
      // Reopening wrote the status event first; bind the real comment before intent evaluation.
      this.db.prepare('UPDATE items SET question_event = ? WHERE uid = ?').run(comment, uid)
    }
    if (status !== undefined && !reopening) {
      eventId = move(comment)
    }
    return { uid, eventId }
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

  /** Moves open items owned by `botId` in `fromChatIds` to `toChat` (e.g. a deleted chat's unique handoff successor). */
  rebindChatItems(
    botId: string,
    fromChatIds: readonly string[],
    toChat: { chatId: string; source: BotItemSource },
    now = Date.now()
  ) {
    return this.transaction(() => rebindOpenChatBotItems(this.db, botId, fromChatIds, toChat, now))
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
