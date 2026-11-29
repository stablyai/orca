// Bot items on this host (bot-items.sqlite, next to bot-work.sqlite): one row of current state per
// item and an append-only event log, each write one transaction with any mail it owes. The status machine and who may write which field are enforced inside those transactions.
import SyncDatabase from '../sqlite/sync-database'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../shared/agent-session/agent-session-attachments'
import { hardenSqliteDatabaseFiles } from '../sqlite/harden-database-files'
import { BotItemError } from './bot-item-error'
import { ensureKeptWaitingAsks } from './bot-item-waiting-ask-keep'
import { migrateBotItems, type BotItemRecord } from './bot-items-schema'
import { BotItemsOwner } from './bot-items-owner'
import { ownerCommentAttachmentBody } from './bot-item-comment-attachment-body'
import { agentSessionAttachmentReferences } from '../native-chat/agent-session-attachments/agent-session-attachment-references'
import { eventRecordOf } from './bot-items-rows'
import {
  askRecheckOutcomes,
  askRecheckRecorded,
  askRechecksMailedSince,
  beginAskRecheck,
  ensureAskRechecks,
  hasAskRechecks,
  openAskRechecks,
  settleAskRecheck,
  skipStaleAskRecheck,
  type BotItemAskRecheckRow
} from './bot-item-ask-recheck-store'
import { isBotItemSnoozed, isBotItemStale } from '../../shared/bots/bot-items'
import { botItemQuestionLine, botItemQuestionShape } from '../../shared/bots/bot-item-ask'

export { BotItemError }

const OWED_ATTACHMENT_COMMENTS = `mail = 'owed' AND kind = 'commented'
  AND json_extract(actor, '$.kind') = 'owner'
  AND (json_array_length(data, '$.images') > 0
    OR instr(lower(json_extract(data, '$.text')), '${AGENT_SESSION_ATTACHMENTS_DIR_NAME}') > 0)`

export class BotItemsStore extends BotItemsOwner {
  /** The file lives in the profile folder, which exists before any runtime reads it. */
  static open(path: string): BotItemsStore {
    const db = new SyncDatabase(path)
    db.pragma('journal_mode = WAL')
    db.pragma('busy_timeout = 5000')
    const writable = migrateBotItems(db)
    if (writable) {
      ensureKeptWaitingAsks(db)
      ensureAskRechecks(db)
      db.exec(`CREATE INDEX IF NOT EXISTS idx_item_events_comment_request
        ON item_events(item_uid, json_extract(data, '$.requestId'))
        WHERE kind = 'commented' AND json_extract(data, '$.requestId') IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_item_events_owed_attachment_comments
        ON item_events(id) WHERE ${OWED_ATTACHMENT_COMMENTS};
        CREATE INDEX IF NOT EXISTS idx_item_events_status_at
        ON item_events(item_uid, created_at) WHERE kind = 'status'`)
    }
    if (path !== ':memory:') {
      hardenSqliteDatabaseFiles(path)
    }
    return new BotItemsStore(db, !writable)
  }

  /** Question re-checks run only on a file this build writes, with their table there. */
  askRecheckReady(): boolean {
    return !this.readOnly && hasAskRechecks(this.db)
  }

  /** Needs you items from `cursor` (a uid; null from the first), round the ring once, each open ask of
   *  the owning bot that is due and has no re-check yet. `staleDays` names each bot this host has; an
   *  item of any other bot is left. At most `budget.items` items are read, and at most
   *  `budget.pairings` read all their history for a waiting ask that is not kept; `next` is where the
   *  following pass resumes, null when the ring was read through. One item that fails is skipped. */
  askRecheckCandidates(
    now: number,
    afterMs: number,
    staleDays: Readonly<Record<string, number | null>>,
    cursor: string | null,
    budget: { items: number; pairings: number }
  ): { candidates: BotItemAskRecheckCandidate[]; next: string | null } {
    const uids = this.db
      .prepare(`SELECT uid FROM items WHERE status = 'needs_you' ORDER BY uid`)
      .all()
      .flatMap((row) => (typeof row.uid === 'string' ? [row.uid] : []))
    const from =
      cursor === null
        ? 0
        : Math.max(
            0,
            uids.findIndex((uid) => uid >= cursor)
          )
    const candidates: BotItemAskRecheckCandidate[] = []
    let pairings = budget.pairings
    for (let step = 0; step < uids.length; step++) {
      const uid = uids[(from + step) % uids.length]!
      if (step >= budget.items) {
        return { candidates, next: uid }
      }
      try {
        const item = this.get(uid)
        if (!item || staleDays[item.ownerBotId] === undefined || isBotItemSnoozed(item, now)) {
          continue
        }
        // A waiting ask not kept costs a read of all the item's history: only so many per pass.
        if (this.waitingAskKept(item) === undefined && pairings-- <= 0) {
          return { candidates, next: uid }
        }
        const facts = this.askFacts(item, now, staleDays[item.ownerBotId] ?? null)
        if (facts && facts.askAt + afterMs <= now && !askRecheckRecorded(this.db, facts.ask)) {
          candidates.push(facts)
        }
      } catch (error) {
        console.warn('[bots] items: question re-check skipped an item it could not read', error)
      }
    }
    return { candidates, next: null }
  }

  /** The item's open ask as a re-check reads it, or null when it has none. `stale`: hidden as Stale. */
  private askFacts(
    item: BotItemRecord,
    now: number,
    staleDays: number | null
  ): BotItemAskRecheckCandidate | null {
    const ask = this.openAskOf(item)
    const row =
      ask === null ? undefined : this.db.prepare('SELECT * FROM item_events WHERE id = ?').get(ask)
    if (row === undefined) {
      return null
    }
    const open = eventRecordOf(row)
    const shape = botItemQuestionShape(open.data)
    return {
      uid: item.uid,
      number: item.number,
      ownerBotId: item.ownerBotId,
      ask: open.id,
      askAt: open.createdAt,
      askChatId: open.actor.kind === 'bot' ? open.actor.chatId : item.chatId,
      gist: botItemQuestionLine(shape.decisions[0]?.question ?? shape.body),
      stale: isBotItemStale({ ...item, links: [] }, staleDays, now)
    }
  }

  /** `ask` as a re-check sees it now: null when its item is gone; `open` while it is the item's open
   *  question, unsnoozed and not Stale. */
  askRecheckFacts(
    uid: string,
    ask: number,
    now: number,
    staleDays: number | null
  ): (BotItemAskRecheckCandidate & { open: boolean }) | null {
    const item = this.get(uid)
    if (!item) {
      return null
    }
    const facts = this.askFacts(item, now, staleDays)
    if (!facts || facts.ask !== ask) {
      return { ...(facts ?? emptyFacts(item)), ask, open: false }
    }
    return { ...facts, open: !facts.stale && !isBotItemSnoozed(item, now) }
  }

  /** Records the intent for a wake only while its ask is open, in this one call, so no item write
   *  lands between the check and the record. False when it is not, or already has one. */
  askRecheckBegin(row: {
    ask: number
    uid: string
    messageId: string
    sessionId: string
    at: number
    staleDays: number | null
  }): boolean {
    return (
      !this.readOnly &&
      this.askRecheckFacts(row.uid, row.ask, row.at, row.staleDays)?.open === true &&
      beginAskRecheck(this.db, row)
    )
  }

  askRecheckSettle(ask: number, outcome: 'sent' | 'taken' | 'retiring' | 'retired'): boolean {
    return !this.readOnly && settleAskRecheck(this.db, ask, outcome)
  }

  askRecheckSkipStale(ask: number, uid: string, at: number): void {
    if (!this.readOnly) {
      skipStaleAskRecheck(this.db, ask, uid, at)
    }
  }

  askRechecksMailedSince(at: number): number {
    return askRechecksMailedSince(this.db, at)
  }

  askRecheckOpenRows(
    uids: readonly string[] | null,
    afterAsk?: number,
    limit?: number
  ): BotItemAskRecheckRow[] {
    return openAskRechecks(this.db, uids, afterAsk, limit)
  }

  askRecheckOutcomes(): ReturnType<typeof askRecheckOutcomes> {
    return askRecheckOutcomes(this.db)
  }

  /** Accepted uploads stay with the outbox until mail has custody, even when the first chat is deleted. */
  owedCommentAttachmentUploads(root: string): string[] {
    const uploads = new Set<string>()
    const rows = this.db
      .prepare(`SELECT * FROM item_events WHERE ${OWED_ATTACHMENT_COMMENTS} ORDER BY id`)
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

/** A due question re-check: the ask, when and from which chat it was asked, its first line. */
export type BotItemAskRecheckCandidate = {
  uid: string
  number: number
  ownerBotId: string
  ask: number
  askAt: number
  askChatId: string
  gist: string
  /** Hidden as Stale from its owner: skipped for good, never woken. */
  stale: boolean
}

function emptyFacts(item: BotItemRecord): BotItemAskRecheckCandidate {
  return {
    uid: item.uid,
    number: item.number,
    ownerBotId: item.ownerBotId,
    ask: 0,
    askAt: 0,
    askChatId: item.chatId,
    gist: '',
    stale: false
  }
}
