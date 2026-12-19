import type { ReportMember } from '../../../../../shared/orchestration/mailbox/orchestration-check-output'
import type { OrchestrationDb } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import { getMessagesByIds } from './messages-by-id'
import { exposeUtcTimestamp } from '../utc-timestamp'
import { resetRunMailboxAudienceCache } from './run-mailbox-audience-cache'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { messageIdBindings } from './message-read-mailboxes'
import type { MailTaker } from './mail-taker'

// Held reports and non-leading members never enter a second delivery on their own.
export const DELIVERABLE_MAIL_SQL = `NOT EXISTS (
  SELECT 1 FROM coordinator_reports r WHERE r.message_id = messages.id AND r.anchor IS NOT r.message_id
)`
export const COORDINATOR_REPORT_SCHEMA = `
CREATE TABLE IF NOT EXISTS coordinator_reports (
  message_id TEXT PRIMARY KEY,
  mailbox TEXT NOT NULL,
  accepted_ms INTEGER NOT NULL,
  anchor TEXT
);
CREATE INDEX IF NOT EXISTS idx_pending_coordinator_reports
  ON coordinator_reports(mailbox, accepted_ms) WHERE anchor IS NULL;
CREATE INDEX IF NOT EXISTS idx_coordinator_deadlines ON coordinator_reports(accepted_ms) WHERE anchor IS NULL;
CREATE TABLE IF NOT EXISTS coordinator_report_blocks(mailbox TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS coordinator_action_mail(message_id TEXT PRIMARY KEY);
CREATE INDEX IF NOT EXISTS idx_coordinator_report_anchor ON coordinator_reports(anchor);
-- A reader predating report holds can consume an original directly.
CREATE TRIGGER IF NOT EXISTS coordinator_report_read AFTER UPDATE OF read ON messages
WHEN NEW.read = 1 AND OLD.read = 0 AND NEW.type = 'status'
BEGIN
  DELETE FROM coordinator_reports WHERE message_id = NEW.id AND anchor IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS coordinator_report_cleanup AFTER DELETE ON messages
BEGIN
  DELETE FROM coordinator_reports WHERE message_id = OLD.id;
  DELETE FROM coordinator_action_mail WHERE message_id = OLD.id;
END;`

export function reportIntervalMs(value: unknown = 60): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1440) {
    throw new RangeError(
      'Coordinator report interval must be an integer between 1 and 1440 minutes.'
    )
  }
  return value * 60_000
}

type Deadline = { mailbox: string; accepted: number }
export type ReportReceipt = { held?: true; dueAt?: string; deliveredWith?: string }

export class CoordinatorReports {
  active = false
  private timer?: NodeJS.Timeout
  private notify?: (mailbox: string) => void
  private interval = reportIntervalMs()
  private queued = false
  private target: (runId: string) => 'open' | 'closed' | 'linked' = () => 'open'

  constructor(private readonly owner: OrchestrationDb) {}

  start(
    minutes: number | undefined,
    notify: (mailbox: string) => void,
    target?: CoordinatorReports['target']
  ): void {
    this.target = target ?? this.target
    // An older reader may have consumed only the first page of a released batch.
    this.owner.db.exec(`DELETE FROM coordinator_reports AS r
      WHERE r.anchor <> r.message_id
        AND EXISTS (SELECT 1 FROM messages WHERE id = r.message_id AND read = 0)
        AND EXISTS (SELECT 1 FROM messages WHERE id = r.anchor AND read = 1)`)
    for (const row of this.owner.db
      .prepare('SELECT mailbox FROM coordinator_report_blocks')
      .all()) {
      this.rebound(String(row.mailbox).slice(4))
    }
    this.notify = notify
    this.owner.onClose(() => {
      this.notify = undefined
      clearTimeout(this.timer)
    })
    this.configure(minutes)
  }

  rebound(runId: string): void {
    const mailbox = `run:${runId}`
    if (
      this.owner.db
        .prepare('SELECT 1 FROM coordinator_report_blocks WHERE mailbox = ?')
        .get(mailbox) &&
      this.target(runId) !== 'closed'
    ) {
      this.owner.db.prepare('DELETE FROM coordinator_report_blocks WHERE mailbox = ?').run(mailbox)
      this.afterCommit()
    }
  }

  configure(minutes?: number): void {
    this.interval = reportIntervalMs(minutes)
    this.schedule()
  }

  private oldest(mailbox?: string): Deadline | undefined {
    const where = mailbox
      ? ' AND mailbox = ?'
      : ' AND mailbox NOT IN (SELECT mailbox FROM coordinator_report_blocks)'
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mailbox and accepted_ms are NOT NULL.
    return this.owner.db
      .prepare(
        `SELECT mailbox, accepted_ms AS accepted FROM coordinator_reports
       WHERE anchor IS NULL${where} ORDER BY accepted_ms, rowid LIMIT 1`
      )
      .get(...(mailbox ? [mailbox] : [])) as Deadline | undefined
  }

  dueAt(mailbox: string): string | undefined {
    const first = this.oldest(mailbox)
    return first && new Date(first.accepted + this.interval).toISOString()
  }

  // Run after address resolution and inside the insert savepoint, before any post-commit wake.
  accept(row: MessageRow, purpose?: 'report' | 'act'): MessageRow & ReportReceipt {
    const mailbox = row.to_handle
    if (
      !mailbox.startsWith('run:') ||
      row.read !== 0 ||
      row.delivery_contract !== 'current_delivery'
    ) {
      return row
    }
    const db = this.owner.db
    const normal = row.priority === 'normal' && row.type === 'status'
    if (purpose === 'act' && normal) {
      db.prepare('INSERT INTO coordinator_action_mail(message_id) VALUES (?)').run(row.id)
    }
    const actionable =
      purpose === 'act' ||
      !normal ||
      row.thread_id ||
      row.reply_to ||
      row.from_handle.startsWith('orca:')
    if (purpose !== 'report' && !actionable) {
      return row
    }
    const target = this.target(row.run_id)
    if (target === 'linked') {
      return row
    }
    if (
      purpose === 'report' &&
      normal &&
      this.owner.getRun(row.run_id)?.home_database === 'this_database'
    ) {
      db.prepare(
        'INSERT INTO coordinator_reports(message_id, mailbox, accepted_ms) VALUES (?, ?, ?)'
      ).run(row.id, mailbox, Date.now())
      this.active = true
      this.afterCommit()
      return { ...row, held: true, dueAt: this.dueAt(mailbox) }
    }
    if (actionable && target === 'open' && this.attach(mailbox, row.id)) {
      this.afterCommit()
    }
    return row
  }

  // The native message that releases a batch owns its existing operation id, retries and reply route.
  private attach(mailbox: string, anchor: string): boolean {
    const result = this.owner.db
      .prepare('UPDATE coordinator_reports SET anchor = ? WHERE mailbox = ? AND anchor IS NULL')
      .run(anchor, mailbox)
    return Number(result.changes) > 0
  }

  releaseDue(now: number): string | undefined {
    return runLifecycleWriteTransaction(this.owner.db, 'release_coordinator_reports', () => {
      const first = this.oldest()
      if (!first || first.accepted + this.interval > now) {
        return undefined
      }
      const { mailbox } = first
      const target = this.target(mailbox.slice(4))
      if (target === 'closed') {
        const inserted = this.owner.db
          .prepare('INSERT OR IGNORE INTO coordinator_report_blocks(mailbox) VALUES (?)')
          .run(mailbox)
        if (inserted.changes) {
          console.warn('[orchestration] Reports waiting for a coordinator', mailbox)
        }
        return undefined
      }
      if (target === 'linked') {
        this.owner.db
          .prepare('DELETE FROM coordinator_reports WHERE mailbox = ? AND anchor IS NULL')
          .run(mailbox)
      } else {
        const anchor = this.owner.db
          .prepare(
            'SELECT message_id FROM coordinator_reports WHERE mailbox = ? AND anchor IS NULL ORDER BY rowid LIMIT 1'
          )
          .get(mailbox)?.message_id
        if (typeof anchor !== 'string' || !this.attach(mailbox, anchor)) {
          return undefined
        }
      }
      resetRunMailboxAudienceCache(this.owner, mailbox)
      return mailbox
    })
  }

  private afterCommit(): void {
    if (this.queued || !this.notify) {
      return
    }
    this.queued = true
    queueMicrotask(() => {
      this.queued = false
      if (!this.notify) {
        return
      }
      this.schedule()
    })
  }

  private schedule(): void {
    clearTimeout(this.timer)
    const first = this.oldest()
    this.active = !!first
    if (!first || !this.notify) {
      return
    }
    this.timer = setTimeout(
      () => {
        let mailbox
        try {
          mailbox = this.releaseDue(Date.now())
        } catch (error) {
          console.warn('[orchestration] Report release failed, retrying', error)
          this.timer = setTimeout(() => this.schedule(), 5000)
          this.timer.unref()
          return
        }
        this.schedule()
        if (mailbox) {
          this.notify?.(mailbox)
        }
      },
      Math.max(0, first.accepted + this.interval - Date.now())
    )
    this.timer.unref()
  }

  // Runs inside the read savepoint. Only a consuming check or a whole card takes the batch.
  onRead(ids: string[], taker: MailTaker, delivered: boolean): void {
    const { idSet, params } = messageIdBindings(ids)
    if (taker.kind === 'reply' || taker.kind === 'orca' || taker.kind === 'dropped') {
      const result = this.owner.db
        .prepare(`UPDATE coordinator_reports SET anchor = NULL
        WHERE anchor IN (${idSet}) AND message_id <> anchor
        AND EXISTS (SELECT 1 FROM messages WHERE id = coordinator_reports.message_id AND read = 0)`)
        .run(...params)
      if (result.changes) {
        this.active = true
        this.afterCommit()
      }
      return
    }
    const stamp = delivered ? ', delivered_at = COALESCE(m.delivered_at, a.delivered_at)' : ''
    this.owner.db
      .prepare(`UPDATE messages AS m SET read = 1${stamp}
      FROM coordinator_reports r JOIN messages a ON a.id = r.anchor
      WHERE r.anchor IN (${idSet}) AND r.message_id <> r.anchor AND m.id = r.message_id`)
      .run(...params)
  }

  members(anchor: string): ReportMember[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: projection of native message columns.
    const rows = this.owner.db
      .prepare(
        `SELECT m.id, m.from_handle AS sender, m.created_at AS timestamp, m.subject, m.body, m.sequence,
         m.payload, m.thread_id, m.reply_to, m.run_id, m.to_handle, m.type, m.priority,
         m.delivery_contract, m.delivered_at
       FROM coordinator_reports r JOIN messages m ON m.id = r.message_id
       WHERE r.anchor = ? ORDER BY m.sequence`
      )
      .all(anchor) as ReportMember[]
    return rows.map((row) => ({
      ...row,
      timestamp: exposeUtcTimestamp(row.timestamp)!,
      delivered_at: exposeUtcTimestamp(row.delivered_at)
    }))
  }

  pending(mailbox: string): MessageRow[] {
    const dueAt = this.dueAt(mailbox)
    if (!dueAt) {
      return []
    }
    const rows = this.owner.db
      .prepare(
        'SELECT message_id FROM coordinator_reports WHERE mailbox = ? AND anchor IS NULL ORDER BY rowid LIMIT 100'
      )
      .all(mailbox)
    const ids = rows.map((row) => String(row.message_id))
    const messages = getMessagesByIds(this.owner, ids)
    return ids.flatMap((id) => {
      const row = messages.get(id)
      return row ? [{ ...row, held: true, dueAt }] : []
    })
  }

  describe(row: MessageRow): MessageRow & ReportReceipt {
    if (!row.to_handle.startsWith('run:') || row.type !== 'status') {
      return row
    }
    const anchor = this.owner.db
      .prepare('SELECT anchor FROM coordinator_reports WHERE message_id = ?')
      .get(row.id)?.anchor
    if (anchor === null) {
      return { ...row, held: true, dueAt: this.dueAt(row.to_handle) }
    }
    return typeof anchor === 'string' && anchor !== row.id ? { ...row, deliveredWith: anchor } : row
  }
}
