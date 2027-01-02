import type { BotItemCommitted, ItemReminderScope } from '#shared/bots/items/bot-item-committed'
// Bot items on this host (bot-items.sqlite, next to bot-work.sqlite): one row of current state per
// item and an append-only event log, each write one transaction with any mail it owes. The status machine and who may write which field are enforced inside those transactions.
import type SyncDatabase from '../../sqlite/sync-database'
import {
  BotPrWatchTables,
  type BotPrWatchArmInput,
  type BotPrWatchSyncScope
} from '../automations/bot-pr-watch-tables'
import type { BotPrWatchPatch } from '../automations/bot-pr-watch-triggers'
import {
  registerWaitingAskReader,
  hasKeptWaitingAsks,
  keepWaitingAsksQuietly,
  type PendingWaitingAsk
} from './bot-item-waiting-ask-keep'
import { BotItemsReads, type BotItemListQuery } from './bot-items-reads'
import { BotItemMailOutbox } from './bot-item-mail-outbox'
import { BotItemNeedsYouCounts } from './bot-item-needs-you-counts'
import { BotItemOrcaWrites } from './bot-item-orca-writes'
import { BotItemSlackIntentQueue } from './bot-item-slack-intent-queue'
import { BotItemSteps } from './bot-item-steps'
import { BotItemTransactions } from './bot-item-transactions'
import { BotItemsEdits } from './bot-items-edits'
import { openBotItemsFile, openBotItemsFileReadOnly } from './bot-items-file'
import { BotItemsOwner } from './bot-items-owner'
import { siblingChatOfAsk } from './bot-item-chat-questions'
import type { BotItemRecord } from './bot-items-schema'
import {
  movedItemIds,
  openMovedCards,
  readMovingItems,
  takesMovedItems,
  writeMovedItems,
  type MovedUploads
} from './bot-items-move'
import type { MovedItems } from './bot-moved-items'
import { BotItemsTables } from './bot-items-tables'
import { readOwnerStatusTargets } from './bot-items-view-rows'
import { BotItemsWrites } from './bot-items-writes'

type AnswerChats = { chatId: string; sibling: string | null }

/** The items file's calls, each answered by the part that owns it; `BOT_ITEMS_OPS` names those a worker runs. */
export class BotItemsStore {
  private readonly tables: BotItemsTables
  private readonly reads: BotItemsReads
  private readonly transactions: BotItemTransactions
  private readonly edits: BotItemsEdits
  private readonly writes: BotItemsWrites
  private readonly orcaWrites: BotItemOrcaWrites
  private readonly ownerWrites: BotItemsOwner
  private readonly mail: BotItemMailOutbox
  private readonly needsYouCounts: BotItemNeedsYouCounts
  private readonly prWatches: BotPrWatchTables
  private readonly slackIntents: BotItemSlackIntentQueue

  private readonly readerAsks?: Map<string, PendingWaitingAsk>

  constructor(
    private readonly db: SyncDatabase,
    /** A newer Orca changed this file in a way this one can't follow, or a WAL reader handle: reads only. */
    readonly readOnly: boolean,
    private readonly canMutateSchema = !readOnly,
    readonly readerReady = false,
    committed?: (item: BotItemCommitted) => void
  ) {
    if (readOnly && canMutateSchema) {
      this.readerAsks = registerWaitingAskReader(db)
    }
    const tables = new BotItemsTables(db, canMutateSchema)
    const transactions = new BotItemTransactions(
      db,
      readOnly,
      (actionId) => this.slackIntents.planForAction(actionId),
      committed
    )
    const steps = new BotItemSteps(db, tables, transactions)
    this.tables = tables
    this.transactions = transactions
    this.reads = new BotItemsReads(db, readOnly, canMutateSchema, tables, transactions)
    this.edits = new BotItemsEdits(db, tables, transactions, steps)
    this.writes = new BotItemsWrites(db, tables, transactions, steps)
    this.orcaWrites = new BotItemOrcaWrites(db, readOnly, tables, this.reads, transactions, steps)
    this.ownerWrites = new BotItemsOwner(db, tables, transactions, steps)
    this.mail = new BotItemMailOutbox(db, canMutateSchema, tables, transactions)
    this.needsYouCounts = new BotItemNeedsYouCounts(db)
    this.prWatches = new BotPrWatchTables(db, readOnly, (write) => transactions.run(write))
    this.slackIntents = new BotItemSlackIntentQueue(db, readOnly, transactions)
  }

  static open(
    path: string,
    options?: { committed?: (item: BotItemCommitted) => void }
  ): BotItemsStore {
    const { db, access, readerReady } = openBotItemsFile(path)
    return new BotItemsStore(
      db,
      access === 'read-only',
      access === 'current',
      readerReady,
      options?.committed
    )
  }

  /** Opens a read-only WAL handle on an already-migrated file; null tells the caller to use the writer. */
  static openReadOnly(path: string): BotItemsStore | null {
    const opened = openBotItemsFileReadOnly(path)
    if (opened.fallbackToWriter) {
      return null
    }
    return new BotItemsStore(opened.db, true, true)
  }

  takePendingWaitingAsks(): PendingWaitingAsk[] {
    const pending = Array.from(this.readerAsks?.values() ?? [])
    this.readerAsks?.clear()
    return pending
  }

  keepWaitingAsks(entries: readonly PendingWaitingAsk[]): void {
    if (!this.readOnly && entries.length > 0 && hasKeptWaitingAsks(this.db)) {
      keepWaitingAsksQuietly(this.db, entries)
    }
  }

  set reminderScope(scope: ItemReminderScope | undefined) {
    this.transactions.reminderScope = this.canMutateSchema ? scope : undefined
  }
  getForReminder(uid: string, statusEvent: number) {
    const latest = this.db
      .prepare(
        "SELECT id FROM item_events WHERE item_uid=? AND kind IN ('made','status') ORDER BY id DESC LIMIT 1"
      )
      .get(uid)
    return latest?.id === statusEvent ? this.tables.get(uid) : null
  }
  pendingReminders(botId: string): BotItemCommitted[] {
    if (
      !this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='item_reminder_outbox'")
        .get()
    ) {
      return []
    }
    return this.db
      .prepare('SELECT facts FROM item_reminder_outbox WHERE bot=? ORDER BY event LIMIT 64')
      .all(botId)
      .map((row) => JSON.parse(String(row.facts)))
  }
  acknowledgeReminders(botId: string, ids: number[]) {
    this.transactions.run(() => {
      const remove = this.db.prepare('DELETE FROM item_reminder_outbox WHERE bot=? AND event=?')
      for (const id of ids) {
        remove.run(botId, id)
      }
    })
  }

  dispose(): void {
    this.db.close()
  }

  shrinkMemory(): void {
    if (!this.db.isTransaction) {
      try {
        this.db.pragma('shrink_memory')
      } catch {
        // Best-effort release of idle SQLite page cache.
      }
    }
  }

  // One item
  /** Resolve the current question and its sibling in one worker read only for explicit opens. */
  get(uid: string, answerForBot: string): AnswerChats | null
  get(uid: string): BotItemRecord | null
  get(uid: string, answerForBot?: string): BotItemRecord | AnswerChats | null {
    const item = this.tables.get(uid)
    if (!item || answerForBot === undefined) {
      return item
    }
    if (
      item.ownerBotId !== answerForBot ||
      item.status !== 'needs_you' ||
      item.source.kind === 'automation'
    ) {
      return null
    }
    return { chatId: item.chatId, sibling: siblingChatOfAsk(this.db, item.questionEvent, item) }
  }

  getStatus: BotItemsTables['getStatus'] = (...args) => this.tables.getStatus(...args)
  byNumber: BotItemsTables['byNumber'] = (...args) => this.tables.byNumber(...args)
  newestNumber: BotItemsTables['newestNumber'] = (...args) => this.tables.newestNumber(...args)
  links: BotItemsTables['links'] = (...args) => this.tables.links(...args)
  events: BotItemsTables['events'] = (...args) => this.tables.events(...args)
  eventsBefore: BotItemsTables['eventsBefore'] = (...args) => this.tables.eventsBefore(...args)

  // Across items
  linksTo: BotItemsReads['linksTo'] = (...args) => this.reads.linksTo(...args)
  activeCleanupHolds: BotItemsReads['activeCleanupHolds'] = (...args) =>
    this.reads.activeCleanupHolds(...args)
  nextWaitingCheckBackAt: BotItemsReads['nextWaitingCheckBackAt'] = (...args) =>
    this.reads.nextWaitingCheckBackAt(...args)
  itemsLinking: BotItemsReads['itemsLinking'] = (...args) => this.reads.itemsLinking(...args)
  reportFact: BotItemsReads['reportFact'] = (...args) => this.reads.reportFact(...args)
  titleWhen: BotItemsReads['titleWhen'] = (...args) => this.reads.titleWhen(...args)
  itemSlackOrigin: BotItemsReads['itemSlackOrigin'] = (...args) =>
    this.reads.itemSlackOrigin(...args)
  madeActsFor: BotItemsReads['madeActsFor'] = (...args) => this.reads.madeActsFor(...args)
  linkedDispatchRefs: BotItemsReads['linkedDispatchRefs'] = (...args) =>
    this.reads.linkedDispatchRefs(...args)
  workingDispatchItemUids: BotItemsReads['workingDispatchItemUids'] = (...args) =>
    this.reads.workingDispatchItemUids(...args)
  private readSnapshot<T>(read: () => T): T {
    if (!this.readOnly || this.db.isTransaction) {
      return read()
    }
    this.db.exec('BEGIN')
    try {
      return read()
    } finally {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
    }
  }

  list: BotItemsReads['list'] = (...args) => this.readSnapshot(() => this.reads.list(...args))
  chatsHoldingItems: BotItemsReads['chatsHoldingItems'] = (...args) =>
    this.reads.chatsHoldingItems(...args)
  openInChats: BotItemsReads['openInChats'] = (...args) => this.reads.openInChats(...args)
  chatsWithWork: BotItemsReads['chatsWithWork'] = (...args) => this.reads.chatsWithWork(...args)
  stopped: BotItemsReads['stopped'] = (...args) => this.reads.stopped(...args)
  markFacts: BotItemsReads['markFacts'] = (...args) => this.reads.markFacts(...args)
  closes: BotItemsReads['closes'] = (...args) => this.reads.closes(...args)
  viewRows: BotItemsReads['viewRows'] = (...args) =>
    this.readSnapshot(() => this.reads.viewRows(...args))
  showRows: BotItemsReads['showRows'] = (...args) => this.reads.showRows(...args)
  ownerShowRows: BotItemsReads['ownerShowRows'] = (...args) => this.reads.ownerShowRows(...args)
  latestEventId: BotItemsReads['latestEventId'] = (...args) => this.reads.latestEventId(...args)

  /** Resolves owner-status targets in one worker call without reading descriptions or events. */
  ownerStatusTargets(refs: readonly string[], includeWorkLinks = false) {
    return readOwnerStatusTargets(this.db, this.canMutateSchema, refs, includeWorkLinks)
  }

  /** Visible Needs you counts and newest non-owner events, plus the next time to refresh. */
  needsYou(
    botIds: readonly string[],
    now: number,
    legacyDays?: Readonly<Record<string, number | null>>,
    people: Pick<BotItemListQuery, 'actsForAccounts'> = { actsForAccounts: null }
  ) {
    return this.needsYouCounts.read(botIds, now, legacyDays, people)
  }

  // A bot's writes
  add: BotItemsEdits['add'] = (...args) => this.edits.add(...args)
  set: BotItemsEdits['set'] = (...args) => this.edits.set(...args)
  comment: BotItemsWrites['comment'] = (...args) => this.writes.comment(...args)
  close: BotItemsWrites['close'] = (...args) => this.writes.close(...args)
  link: BotItemsWrites['link'] = (...args) => this.writes.link(...args)
  reassign: BotItemsWrites['reassign'] = (...args) => this.writes.reassign(...args)

  // Orca's writes
  linkStartedWorker: BotItemOrcaWrites['linkStartedWorker'] = (...args) =>
    this.orcaWrites.linkStartedWorker(...args)
  usageLimitWait: BotItemOrcaWrites['usageLimitWait'] = (...args) =>
    this.orcaWrites.usageLimitWait(...args)
  usageLimitWaitUids: BotItemOrcaWrites['usageLimitWaitUids'] = (...args) =>
    this.orcaWrites.usageLimitWaitUids(...args)
  waitEnded: BotItemOrcaWrites['waitEnded'] = (...args) => this.orcaWrites.waitEnded(...args)
  waitingCheckBacks: BotItemOrcaWrites['waitingCheckBacks'] = (...args) =>
    this.orcaWrites.waitingCheckBacks(...args)
  orcaComment: BotItemOrcaWrites['orcaComment'] = (...args) => this.orcaWrites.orcaComment(...args)

  // The owner's writes
  ownerComment: BotItemsOwner['ownerComment'] = (...args) => this.ownerWrites.ownerComment(...args)
  ownerCommentByRequest: BotItemsOwner['ownerCommentByRequest'] = (...args) =>
    this.ownerWrites.ownerCommentByRequest(...args)
  ownerStatus: BotItemsOwner['ownerStatus'] = (...args) => this.ownerWrites.ownerStatus(...args)
  ownerSnooze: BotItemsOwner['ownerSnooze'] = (...args) => this.ownerWrites.ownerSnooze(...args)

  // Mail and the uploads it holds
  owedMail: BotItemMailOutbox['owedMail'] = (...args) => this.mail.owedMail(...args)
  markMailSent: BotItemMailOutbox['markMailSent'] = (...args) => this.mail.markMailSent(...args)
  owedCommentAttachmentUploads: BotItemMailOutbox['owedCommentAttachmentUploads'] = (...args) =>
    this.mail.owedCommentAttachmentUploads(...args)
  commentAttachmentUploads: BotItemMailOutbox['commentAttachmentUploads'] = (...args) =>
    this.mail.commentAttachmentUploads(...args)
  botCommentUploads: BotItemMailOutbox['botCommentUploads'] = (...args) =>
    this.mail.botCommentUploads(...args)

  // Pull requests bots watch
  prWatchByPr = (prSubject: string) => this.prWatches.byPr(prSubject)
  prWatchArm = (input: BotPrWatchArmInput) => this.prWatches.arm(input)
  prWatchUpdate = (botId: string, prSubject: string, patch: BotPrWatchPatch) =>
    this.prWatches.update(botId, prSubject, patch)
  prWatchMarkTerminal = (
    prSubject: string,
    reason: 'merged' | 'closed',
    eventKey: string | null,
    now = Date.now()
  ) => this.prWatches.markTerminal(prSubject, reason, eventKey, now)
  prWatchSync = (scope: BotPrWatchSyncScope, now = Date.now()) => this.prWatches.sync(scope, now)
  prWatchForgetBot = (botId: string) => this.prWatches.forgetBot(botId)

  // Slack posts for questions
  slackIntentsDirty: BotItemSlackIntentQueue['dirty'] = (...args) =>
    this.slackIntents.dirty(...args)
  slackIntentsDirtyPage: BotItemSlackIntentQueue['dirtyPage'] = (...args) =>
    this.slackIntents.dirtyPage(...args)
  slackIntentsOpen: BotItemSlackIntentQueue['open'] = (...args) => this.slackIntents.open(...args)
  slackIntentsForItem: BotItemSlackIntentQueue['forItem'] = (...args) =>
    this.slackIntents.forItem(...args)
  ackSlackIntent: BotItemSlackIntentQueue['ack'] = (...args) => this.slackIntents.ack(...args)
  setSlackIntentCard: BotItemSlackIntentQueue['setCard'] = (...args) =>
    this.slackIntents.setCard(...args)
  retireSlackIntents: BotItemSlackIntentQueue['retire'] = (...args) =>
    this.slackIntents.retire(...args)
  reconcileSlackIntents: BotItemSlackIntentQueue['reconcile'] = (...args) =>
    this.slackIntents.reconcile(...args)

  // A bot that moves between two computers
  readMovingItems = (botId: string, homes: string[]) => {
    // A question an older Orca wrote has no card planned yet.
    this.slackIntents.reconcile()
    return readMovingItems(this.db, botId, homes)
  }
  takesMovedItems = (moved: MovedItems) => !this.readOnly && takesMovedItems(this.db, moved)
  writeMovedItems = (
    move: { moveId: string; botId: string },
    moved: MovedItems,
    ids: Readonly<Record<string, string>>,
    uploads?: MovedUploads
  ) => this.transactions.run(() => writeMovedItems(this.db, move, moved, ids, uploads))
  movedItemIds = (moveId: string) => movedItemIds(this.db, moveId)
  openMovedCards = (botId: string, hostId: string) =>
    this.transactions.run(() => openMovedCards(this.db, botId, hostId))

  /** Atomically releases a deleted bot's holds, owed mail, open items, and PR watches. */
  forgetBot(
    botId: string,
    now = Date.now()
  ): { closedItems: number; clearedOwedMail: number; deletedPrWatches: boolean } {
    if (this.readOnly) {
      return { closedItems: 0, clearedOwedMail: 0, deletedPrWatches: false }
    }
    const byOwner = 'item_uid IN (SELECT uid FROM items WHERE owner_bot_id = ?)'
    return this.transactions.run(() => {
      const clearedOwedMail = Number(
        this.db
          .prepare(`UPDATE item_events SET mail = NULL WHERE mail = 'owed' AND ${byOwner}`)
          .run(botId).changes
      )
      const closedItems = Number(
        this.db
          .prepare(
            `UPDATE items SET status = 'canceled', question_event = NULL, wait_event = NULL, snoozed_until = NULL,
               close_note = 'Bot deleted', closed_at = ?, updated_at = ?, version = version + 1
             WHERE owner_bot_id = ? AND status NOT IN ('done', 'canceled')`
          )
          .run(now, now, botId).changes
      )
      this.db.prepare(`DELETE FROM active_item_links WHERE ${byOwner}`).run(botId)
      if (hasKeptWaitingAsks(this.db)) {
        this.db.prepare(`DELETE FROM item_waiting_asks WHERE ${byOwner}`).run(botId)
      }
      this.slackIntents.retireBot(botId, now)
      return { closedItems, clearedOwedMail, deletedPrWatches: this.prWatches.deleteBotRows(botId) }
    })
  }
}
