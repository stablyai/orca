import type { RelayDatabase } from '../database/database.js'
import { changes, HeapWindowReaper } from './heap-window-reaper.js'

// Terminal invite readers recheck state/expiry; retain one week only for pairing support, with audit events already durable.
const TERMINAL_INVITE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
// Readers require active/unconsumed and unexpired ≤30s deadlines; settled rows cannot authorize again, so one day is forensic margin.
const INACTIVE_AUTHORIZATION_RETENTION_MS = 24 * 60 * 60 * 1000
// Confirm retries must match the same request and per-phone connection basis; keep one week for pairing support.
const CONFIRM_RESULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
// Nothing in the relay reads audit events back; 90 days covers support and incident questions.
const AUDIT_EVENT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000
// Bounded so one cycle cannot hold row locks or grow WAL without limit; the backlog drains over
// however many cycles it takes.
const REAP_BATCH_ROWS = 5000
// Unindexed, a drained reap rescans the whole heap; retention is days, so minutes of reap lag are harmless.
const UNINDEXED_REAP_PAUSE_MS = 5 * 60 * 1000
// At ~14 rows/page and ~9 ticks/min, budget reaps ~3M rows/day (~2–3 days for 7.4M backlog); empty walks read ~1MB/tick.
const CONFIRM_RESULT_REAP_BUDGET = {
  pagesPerStatement: 16,
  maxPagesPerTick: 128,
  maxRowsPerTick: 250,
  budgetMs: 250
}

// Deletes settled credential rows and old audit events once their retention is over.
export class CredentialRowReaper {
  // committed_at has no index, so a LIMIT delete would plan as a sequential scan of the whole table.
  private readonly confirmResultReaper = new HeapWindowReaper(
    'relay_confirm_results',
    'committed_at <= ?',
    CONFIRM_RESULT_REAP_BUDGET
  )
  private readonly unindexedReapResumesAt = new Map<string, number>()

  constructor(private readonly database: RelayDatabase) {}

  // Idempotent reaping stays outside transition transaction or locks last across unrelated batch deletes.
  async reapSettledCredentials(now: number): Promise<void> {
    await this.reapUnindexed(
      'relay_invites',
      'state IN (?, ?, ?) AND updated_at <= ?',
      ['expired', 'consumed', 'invalidated', now - TERMINAL_INVITE_RETENTION_MS],
      now
    )
    // Use indexed active/deadline range to avoid scanning 1.5GB drained heap; both readers reject expired deadlines regardless of flag, so one-day-old bases are unusable.
    await this.reapBatch('relay_connection_bases', 'active = ? AND deadline <= ?', [
      0,
      now - INACTIVE_AUTHORIZATION_RETENTION_MS
    ])
    // consumed_at, not deadline: consumption is what settles this row, and it can happen well
    // before the deadline, so measuring from it retains the row for the full window either way.
    await this.reapUnindexed(
      'relay_direct_authorizations',
      'consumed_at IS NOT NULL AND consumed_at <= ?',
      [now - INACTIVE_AUTHORIZATION_RETENTION_MS],
      now
    )
    await this.confirmResultReaper.reap(this.database, [now - CONFIRM_RESULT_RETENTION_MS])
    // Ordered so the plan walks relay_audit_events_at from its oldest entry: unordered, a LIMIT
    // can plan as a sequential scan that rereads the retained rows before reaching the old ones.
    await this.reapBatch('relay_audit_events', 'at <= ?', [now - AUDIT_EVENT_RETENTION_MS], 'at')
  }

  // Paused before the delete, so an overlapping or failed reap waits too; only a full batch (a backlog) clears it.
  private async reapUnindexed(
    table: string,
    predicate: string,
    params: unknown[],
    now: number
  ): Promise<void> {
    if (now < (this.unindexedReapResumesAt.get(table) ?? 0)) {
      return
    }
    this.unindexedReapResumesAt.set(table, now + UNINDEXED_REAP_PAUSE_MS)
    if ((await this.reapBatch(table, predicate, params)) >= REAP_BATCH_ROWS) {
      this.unindexedReapResumesAt.delete(table)
    }
  }

  // Delete located physical ctid/rowid; PostgreSQL ANY(TID array) guarantees TID scan, while IN can hash-join a full heap scan.
  private async reapBatch(
    table: string,
    predicate: string,
    params: unknown[],
    orderBy?: string
  ): Promise<number> {
    const sqlite = this.database.dialect === 'sqlite'
    const address = sqlite ? 'rowid' : 'ctid'
    const order = orderBy ? `ORDER BY ${orderBy} ` : ''
    const batch = `SELECT ${address} FROM ${table} WHERE ${predicate} ${order}LIMIT ${REAP_BATCH_ROWS}`
    const rows = await this.database.query(
      sqlite
        ? `DELETE FROM ${table} WHERE rowid IN (${batch})`
        : `DELETE FROM ${table} WHERE ctid = ANY(ARRAY(${batch}))`,
      params
    )
    return changes(rows)
  }
}
