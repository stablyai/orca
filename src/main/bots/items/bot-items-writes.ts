// A bot commenting, closing and linking its own items (comments go on closed items too, and from the
// bot that made one with `--for`; the rest only on open ones), any agent linking its own work to any
// open item, and a bot or the owner handing an item to someone else.
import type SyncDatabase from '../../sqlite/sync-database'
import { isOpenBotItemStatus, type BotItemCommentImage } from '#shared/bots/items/bot-items'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { BotItemError } from './bot-item-error'
import { botItemStillAsks } from './bot-item-still-asks'
import { assertBotItemVersion } from './bot-items-edits'
import { assertBotItemAttach, type BotItemsTables } from './bot-items-tables'
import {
  assertBotItemText,
  assertCheckedLinksUnchanged,
  linkWords,
  mailsItemChat,
  prepareBotItemClose,
  uniqueBotItemLinks,
  type BotItemBotActor,
  type BotItemCloseOptions,
  type BotItemLinkInput,
  type BotItemOwnerActor,
  type BotItemWriteOutcome
} from './bot-items-input'
import type { ItemWaitFacts } from '#shared/automations/item-wait-events'
import { reassignEventData, relativeFileLinkResolutions } from './bot-items-rows'
import type { BotItemReassignOptions, BotItemReassignTarget } from './bot-items-schema'
import type { BotItemSteps } from './bot-item-steps'
import type { BotItemTransactions } from './bot-item-transactions'

export class BotItemsWrites {
  constructor(
    private readonly db: SyncDatabase,
    private readonly tables: Pick<
      BotItemsTables,
      'events' | 'links' | 'requireItem' | 'requireOwnerWrite'
    >,
    private readonly transactions: Pick<
      BotItemTransactions,
      'appendEvent' | 'openQuestions' | 'run'
    >,
    private readonly steps: Pick<
      BotItemSteps,
      | 'closedLinksAdvice'
      | 'endSnooze'
      | 'insertLinks'
      | 'moveToWorking'
      | 'picksUpOnWorker'
      | 'writeStatus'
    >
  ) {}

  /** `images` were admitted and claimed on the host first; attachments alone make a comment. */
  comment(
    uid: string,
    commentText: string,
    actor: BotItemBotActor,
    images: readonly BotItemCommentImage[] = [],
    now = Date.now()
  ): BotItemWriteOutcome {
    assertBotItemText('text', commentText)
    if (!commentText.trim() && images.length === 0) {
      throw new BotItemError('invalid_argument', 'A comment needs its text.')
    }
    return this.transactions.run(() => {
      const item = this.tables.requireItem(uid)
      const maker = actor.botId !== item.ownerBotId && actor.botId === item.madeBy?.botId
      // The bot that made it with `--for` comments too, through its caller's bot request, which is
      // the comment's mail.
      if (actor.botId !== item.ownerBotId && !maker) {
        throw new BotItemError(
          'not_owner',
          `Item ${item.number} belongs to another bot. Read it, or ask its bot.`
        )
      }
      const mail = !maker && mailsItemChat(item, actor)
      const data = { text: commentText, ...(images.length > 0 ? { images } : {}) }
      const eventId = this.transactions.appendEvent(uid, 'commented', actor, data, mail, now)
      if (maker || item.status !== 'needs_you') {
        return { uid, eventId }
      }
      const tip = botItemStillAsks(this.tables, item, this.transactions.openQuestions(item))
      return { uid, eventId, advice: { codes: ['still_asks'], tip } }
    })
  }

  /** Done with an optional note, or canceled with a reason. */
  close(
    uid: string,
    to: 'done' | 'canceled',
    note: string | undefined,
    actor: BotItemBotActor,
    /** Whom the closing chat acts for, kept on the close. */
    actsFor?: readonly BotRequestAsker[],
    now = Date.now(),
    options?: BotItemCloseOptions
  ): BotItemWriteOutcome {
    const { closeNote, forceReason } = prepareBotItemClose(to, note, options)
    return this.transactions.run(() => {
      const item = this.tables.requireItem(uid)
      this.tables.requireOwnerWrite(item, actor)
      assertCheckedLinksUnchanged(item, this.tables.links(item.uid), options?.checkedLinks)
      const advice = this.steps.writeStatus(uid, to, null, actor, now, closeNote)
      const data = {
        from: item.status,
        to,
        ...(closeNote ? { note: closeNote } : {}),
        ...(options?.force ? { forced: true } : {}),
        ...(forceReason ? { forceReason } : {}),
        ...(actsFor ? { actsFor } : {})
      }
      const mail = mailsItemChat(item, actor)
      const eventId = this.transactions.appendEvent(uid, 'status', actor, data, mail, now)
      return { uid, eventId, ...(advice ? { advice } : {}) }
    })
  }

  /** `startedBy`: the agent whose chat started each linked Dispatch, as orchestration records it. */
  link(
    uid: string,
    links: readonly BotItemLinkInput[],
    actor: BotItemBotActor,
    startedBy: Readonly<Record<string, string | null>> = {},
    now = Date.now(),
    /** Linked automations' names and triggers, kept for the Activity once they are gone. */
    automations: readonly ItemWaitFacts[] = []
  ): BotItemWriteOutcome {
    return this.transactions.run(() => {
      const item = this.tables.requireItem(uid)
      assertBotItemAttach(item, actor, links, (dispatchId) => startedBy[dispatchId] ?? null)
      const closed = this.steps.closedLinksAdvice(links)
      const fresh = uniqueBotItemLinks(links, this.tables.links(uid))
      if (fresh.length === 0) {
        return { uid, eventId: null, unchanged: true, ...closed }
      }
      const mail = mailsItemChat(item, actor)
      const kept = automations.filter((facts) =>
        fresh.some((link) => link.kind === 'automation' && link.ref === facts.id)
      )
      const data = {
        links: fresh.map(linkWords),
        ...(kept.length > 0 ? { automations: kept } : {})
      }
      let eventId = this.transactions.appendEvent(uid, 'linked', actor, data, mail, now)
      this.steps.insertLinks(uid, fresh, eventId)
      // A worker its own bot links picks up Planned, Waiting, or unquestioned Needs you.
      if (
        fresh.some((link) => link.kind === 'dispatch') &&
        this.steps.picksUpOnWorker(item, actor.botId)
      ) {
        eventId = this.steps.moveToWorking(item, actor, mail, now)
      }
      return { uid, eventId, ...closed }
    })
  }

  reassign(
    uid: string,
    target: BotItemReassignTarget,
    actor: BotItemBotActor | BotItemOwnerActor,
    options: BotItemReassignOptions = {},
    now = Date.now()
  ): BotItemWriteOutcome & {
    previousOwnerBotId?: string
    retryOwnerBotId?: string
    replayed?: true
  } {
    assertBotItemText('note', options.note)
    const note = options.note?.trim() || undefined
    return this.transactions.run(() => {
      const item = this.tables.requireItem(uid)
      const prior = options.idempotencyKey
        ? this.findCommittedReassign(uid, options.idempotencyKey, target, actor)
        : null
      if (prior) {
        return { uid, ...prior, replayed: true as const }
      }
      if (actor.kind === 'bot') {
        this.tables.requireOwnerWrite(item, actor)
      } else if (!isOpenBotItemStatus(item.status)) {
        throw new BotItemError(
          'item_closed',
          `Item ${item.number} is ${item.status}; reopen it before reassigning.`
        )
      }
      assertBotItemVersion(item, options.expectedVersion)
      if (
        options.expectedChatId !== undefined &&
        (item.chatId !== options.expectedChatId || item.assigneeKind !== null)
      ) {
        throw new BotItemError(
          'item_changed',
          `Item ${item.number} moved to another chat or owner since you checked it, so its ownership was not overwritten. Read it with \`orca bot item show ${item.number}\`.`
        )
      }
      const bot = target.kind === 'bot' ? target : null
      const nextChat = bot?.chatId ?? item.chatId
      const same = bot
        ? !item.assigneeKind && item.ownerBotId === bot.botId && item.chatId === nextChat
        : item.assigneeKind === 'owner'
      if (same) {
        return { uid, eventId: null, unchanged: true }
      }
      if (options.fromBotId !== undefined && item.ownerBotId !== options.fromBotId) {
        return { uid, eventId: null, retryOwnerBotId: item.ownerBotId }
      }
      let wake = false
      if (item.reassignEvent !== null) {
        const sql = `UPDATE item_events SET mail = 'sent' WHERE id = ? AND mail = 'owed'`
        this.db.prepare(sql).run(item.reassignEvent)
      }
      if (!bot) {
        const sql = `UPDATE items SET assignee_kind = 'owner', reassign_event = NULL WHERE uid = ?`
        this.db.prepare(sql).run(uid)
      } else {
        this.steps.endSnooze(uid, actor, now)
        if (bot.botId !== item.ownerBotId && options.fromBotFolder) {
          const delSql = `DELETE FROM item_links WHERE item_uid = ? AND kind = 'file' AND ref = ?`
          const insSql = `INSERT OR IGNORE INTO item_links (item_uid, kind, ref, added_event) VALUES (?, 'file', ?, ?)`
          const [del, ins] = [this.db.prepare(delSql), this.db.prepare(insSql)]
          for (const r of relativeFileLinkResolutions(
            this.tables.links(uid),
            options.fromBotFolder
          )) {
            del.run(uid, r.oldRef)
            ins.run(uid, r.nextRef, r.addedEvent)
          }
        }
        const upd = `UPDATE items SET owner_bot_id = ?, chat_id = ?, source = ?, assignee_kind = NULL, reassign_event = NULL WHERE uid = ?`
        const src = JSON.stringify(bot.source ?? item.source)
        this.db.prepare(upd).run(bot.botId, nextChat, src, uid)
        wake =
          !options.suppressMail &&
          !(actor.kind === 'bot' && actor.botId === bot.botId && actor.chatId === nextChat)
      }
      const data = reassignEventData(
        item,
        target,
        options.fromBotName,
        note,
        options.idempotencyKey
      )
      const eventId = this.transactions.appendEvent(uid, 'reassigned', actor, data, wake, now)
      if (wake) {
        this.db.prepare(`UPDATE items SET reassign_event = ? WHERE uid = ?`).run(eventId, uid)
      }
      return { uid, eventId, ...(bot ? { previousOwnerBotId: item.ownerBotId } : {}) }
    })
  }

  private findCommittedReassign(
    uid: string,
    idempotencyKey: string,
    target: BotItemReassignTarget,
    actor: BotItemBotActor | BotItemOwnerActor
  ): { eventId: number; previousOwnerBotId?: string } | null {
    const row = this.db
      .prepare(
        `SELECT id, data FROM item_events
         WHERE item_uid = ? AND kind = 'reassigned'
           AND json_extract(data, '$.handoverOperationId') = ?
         ORDER BY id DESC LIMIT 1`
      )
      .get(uid, idempotencyKey)
    if (!row || typeof row.id !== 'number' || typeof row.data !== 'string') {
      return null
    }
    try {
      const parsed: unknown = JSON.parse(row.data)
      if (!parsed || typeof parsed !== 'object') {
        return null
      }
      const to = 'to' in parsed ? parsed.to : null
      const toChatId =
        'toChatId' in parsed && typeof parsed.toChatId === 'string' ? parsed.toChatId : null
      if (
        target.kind === 'bot' &&
        (!to ||
          typeof to !== 'object' ||
          !('kind' in to) ||
          to.kind !== 'bot' ||
          !('botId' in to) ||
          to.botId !== target.botId ||
          (target.chatId !== undefined && toChatId !== target.chatId) ||
          (actor.kind === 'bot' && actor.botId !== target.botId))
      ) {
        return null
      }
      const from = 'from' in parsed ? parsed.from : null
      const previousOwnerBotId =
        from &&
        typeof from === 'object' &&
        'kind' in from &&
        from.kind === 'bot' &&
        'botId' in from &&
        typeof from.botId === 'string'
          ? from.botId
          : undefined
      return { eventId: row.id, ...(previousOwnerBotId ? { previousOwnerBotId } : {}) }
    } catch {
      return null
    }
  }
}
