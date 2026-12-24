// Bot items on this host (bot-items.sqlite, next to bot-work.sqlite): one row of current state per
// item and an append-only event log, each write one transaction with any mail it owes. The status machine and who may write which field are enforced inside those transactions.
import SyncDatabase from '../sqlite/sync-database'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../shared/agent-session/agent-session-attachments'
import { hardenSqliteDatabaseFiles } from '../sqlite/harden-database-files'
import { BotItemError } from './bot-item-error'
import { ensureKeptWaitingAsks, hasKeptWaitingAsks } from './bot-item-waiting-ask-keep'
import { migrateBotItems } from './bot-items-schema'
import { BotItemsOwner } from './bot-items-owner'
import {
  assertBotItemAddable,
  type BotItemOwnerActor,
  type BotItemWriteOutcome
} from './bot-items-input'
import {
  assertOwnerEditInput,
  computeOwnerEditDiff,
  findOwnerAddedItemByRequest,
  type BotItemOwnerAddInput,
  type BotItemOwnerEditInput
} from './bot-items-owner-create-edit'
import {
  BotPrWatchTables,
  type BotPrWatchArmInput,
  type BotPrWatchSyncScope
} from './bot-pr-watch-tables'
import type { BotPrWatchPatch } from './bot-pr-watch-triggers'
import { ownerCommentAttachmentBody } from './bot-item-comment-attachment-body'
import { agentSessionAttachmentReferences } from '../native-chat/agent-session-attachments/agent-session-attachment-references'
import { eventRecordOf } from './bot-items-rows'
import { BotItemNeedsYouCounts } from './bot-item-needs-you-counts'
import { readOwnerStatusTargets } from './bot-items-view-rows'
import type { BotItemListQuery } from './bot-items-reads'
import { BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED } from './bot-item-question-origin-card'
import {
  ackSlackIntent,
  hasItemSlackIntentsTable,
  readDirtySlackIntents,
  readItemSlackIntents,
  reconcileSlackIntents,
  retireBotSlackIntents,
  syncSlackIntentsForAction
} from './bot-item-slack-intents'
import {
  readDirtySlackIntentsPage,
  readOpenSlackIntents,
  retireSlackIntents
} from './bot-item-slack-drain-sql'

export { BotItemError }

const OWED_ATTACHMENT_COMMENTS = `mail = 'owed' AND kind = 'commented'
  AND json_extract(actor, '$.kind') = 'owner'
  AND (json_array_length(data, '$.images') > 0
    OR instr(lower(json_extract(data, '$.text')), '${AGENT_SESSION_ATTACHMENTS_DIR_NAME}') > 0)`

export class BotItemsStore extends BotItemsOwner {
  private readonly needsYouCounts = new BotItemNeedsYouCounts(this.db)
  private readonly prWatches = new BotPrWatchTables(this.db, this.readOnly, (write) =>
    this.transaction(write)
  )
  private slackIntentsTable: boolean | null = null

  constructor(
    db: SyncDatabase,
    readOnly: boolean,
    canMutateSchema = !readOnly,
    private slackIntentsEnabled = BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED
  ) {
    super(db, readOnly, canMutateSchema)
  }

  /** Updates the live host toggle for creating new Slack item-question intents without reopening. */
  setSlackIntentsEnabled(enabled: boolean): void {
    this.slackIntentsEnabled = enabled
  }

  private hasSlackIntents = (): boolean =>
    (this.slackIntentsTable ??= hasItemSlackIntentsTable(this.db))

  protected override beforeActionCommit(actionId: number | null): void {
    if (actionId !== null && this.hasSlackIntents()) {
      syncSlackIntentsForAction(this.db, actionId, this.slackIntentsEnabled)
    }
  }

  /** The file lives in the profile folder, which exists before any runtime reads it. */
  static open(path: string, options?: { slackIntentsEnabled?: boolean }): BotItemsStore {
    const db = new SyncDatabase(path, { timeout: 5000 })
    db.exec(`
      PRAGMA auto_vacuum = INCREMENTAL;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA journal_size_limit = 8388608;
      PRAGMA temp_store = MEMORY;
    `)
    const access = migrateBotItems(db)
    if (access === 'current') {
      ensureKeptWaitingAsks(db)
      db.exec(`CREATE INDEX IF NOT EXISTS idx_item_events_comment_request
        ON item_events(item_uid, json_extract(data, '$.requestId'))
        WHERE kind = 'commented' AND json_extract(data, '$.requestId') IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_item_events_owed_attachment_comments
        ON item_events(id) WHERE ${OWED_ATTACHMENT_COMMENTS};
        CREATE INDEX IF NOT EXISTS idx_item_events_status_at
        ON item_events(item_uid, created_at) WHERE kind = 'status';
        CREATE INDEX IF NOT EXISTS idx_items_owner_chat
        ON items(owner_bot_id, chat_id)`)
      db.exec('PRAGMA analysis_limit = 400; PRAGMA optimize = 0x10002;')
    }
    if (path !== ':memory:') {
      hardenSqliteDatabaseFiles(path)
    }
    return new BotItemsStore(
      db,
      access === 'read-only',
      access === 'current',
      options?.slackIntentsEnabled
    )
  }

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

  /** Accepted uploads stay with the outbox until mail has custody, even when the first chat is deleted. */
  owedCommentAttachmentUploads(root: string): string[] {
    const uploads = new Set<string>()
    const rows = this.db
      .prepare(
        `SELECT ${this.columns.event} FROM item_events WHERE ${OWED_ATTACHMENT_COMMENTS} ORDER BY id`
      )
      .iterate()
    for (const row of rows) {
      const body = ownerCommentAttachmentBody(eventRecordOf(row))
      if (body) {
        for (const id of agentSessionAttachmentReferences(root, body)) {
          uploads.add(id)
        }
      }
    }
    return [...uploads]
  }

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

  slackIntentsDirty = (limit = 100) =>
    this.hasSlackIntents() ? readDirtySlackIntents(this.db, limit) : []
  slackIntentsDirtyPage = (
    accountId: string,
    hostId: string,
    afterUid = '',
    afterCycle = 0,
    limit = 100
  ) =>
    this.hasSlackIntents()
      ? readDirtySlackIntentsPage(this.db, accountId, hostId, afterUid, afterCycle, limit)
      : []
  slackIntentsOpen = (limit = 200, afterUid = '', afterCycle = 0) =>
    this.hasSlackIntents() ? readOpenSlackIntents(this.db, limit, afterUid, afterCycle) : []
  slackIntentsForItem = (uid: string) =>
    this.hasSlackIntents() ? readItemSlackIntents(this.db, uid) : []
  ackSlackIntent = (uid: string, cycle: number, revision: number) =>
    !this.readOnly &&
    this.hasSlackIntents() &&
    this.transaction(() => ackSlackIntent(this.db, uid, cycle, revision))
  retireSlackIntents = (
    target: Parameters<typeof retireSlackIntents>[1],
    reason?: Parameters<typeof retireSlackIntents>[2],
    now = Date.now()
  ) =>
    !this.readOnly && this.hasSlackIntents()
      ? this.transaction(() => retireSlackIntents(this.db, target, reason, now))
      : 0
  reconcileSlackIntents = (now = Date.now()) =>
    !this.readOnly && this.hasSlackIntents()
      ? this.transaction(() => reconcileSlackIntents(this.db, this.slackIntentsEnabled, now))
      : { reconciledEvents: 0, retiredStale: 0 }

  /** Atomically releases a deleted bot's holds, owed mail, open items, and PR watches. */
  forgetBot(
    botId: string,
    now = Date.now()
  ): { closedItems: number; clearedOwedMail: number; deletedPrWatches: boolean } {
    if (this.readOnly) {
      return { closedItems: 0, clearedOwedMail: 0, deletedPrWatches: false }
    }
    const byOwner = 'item_uid IN (SELECT uid FROM items WHERE owner_bot_id = ?)'
    return this.transaction(() => {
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
      if (this.hasSlackIntents()) {
        reconcileSlackIntents(this.db, this.slackIntentsEnabled, now)
        retireBotSlackIntents(this.db, botId, 'canceled', now)
      }
      return { closedItems, clearedOwedMail, deletedPrWatches: this.prWatches.deleteBotRows(botId) }
    })
  }

  ownerAdd(
    input: BotItemOwnerAddInput,
    actor: BotItemOwnerActor,
    now = Date.now()
  ): BotItemWriteOutcome & { woke: boolean } {
    assertBotItemAddable({
      title: input.title,
      description: input.description,
      doneMeans: input.doneMeans,
      links: []
    })
    return this.transaction(() => {
      if (input.requestId !== undefined) {
        const existing = findOwnerAddedItemByRequest(this.db, input.ownerBotId, input.requestId)
        if (existing !== null) {
          return { uid: existing.uid, eventId: existing.eventId, created: false, woke: false }
        }
      }
      const outcome = this.insertItem({ ...input, links: [] }, actor, now, {
        mail: input.mail,
        ...(input.requestId !== undefined ? { requestId: input.requestId } : {})
      })
      return { ...outcome, woke: input.mail }
    })
  }

  ownerEdit(
    uid: string,
    changes: BotItemOwnerEditInput,
    actor: BotItemOwnerActor,
    now = Date.now()
  ): BotItemWriteOutcome & { woke: boolean } {
    assertOwnerEditInput(changes)
    return this.transaction(() => {
      const item = this.requireItem(uid)
      const fields = computeOwnerEditDiff(item, changes)
      if (Object.keys(fields).length === 0) {
        return { uid, eventId: null, unchanged: true, woke: false }
      }
      this.writeFields(item, fields)
      const mail =
        item.status === 'working' || item.status === 'waiting' || item.status === 'needs_you'
      const eventId = this.appendEvent(uid, 'edited', actor, { fields }, mail, now)
      return { uid, eventId, woke: mail }
    })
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
}
