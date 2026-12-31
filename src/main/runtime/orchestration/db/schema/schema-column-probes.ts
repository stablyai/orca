import type Database from '../../../../sqlite/sync-database'
import { OUTSTANDING_MAILBOX_INDEX_SQL } from './migrate-v41'
import {
  DISPATCH_PANE_KEY_MATCH_SUFFIX_SQL,
  REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL
} from '../pane-key-match'
import { MAIL_PRIORITY_RANK_SQL } from '../messages/message-priority-order'

type TableColumn = { name: string; notnull: number; dflt_value: unknown }

export function tableColumns(db: Database.Database, table: string): TableColumn[] {
  const rows = db.pragma(`table_info(${table})`)
  return Array.isArray(rows) ? rows : []
}

export function hasColumn(db: Database.Database, table: string, column: string): boolean {
  return tableColumns(db, table).some((r) => r.name === column)
}

export function createMailboxDeliveryIndexesIfPossible(db: Database.Database): void {
  if (
    ['assignee_orca_session_id', 'status', 'completed_at'].every((column) =>
      hasColumn(db, 'dispatch_contexts', column)
    )
  ) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_dispatch_session_presentation
      ON dispatch_contexts(status, completed_at) WHERE assignee_orca_session_id IS NOT NULL`)
  }
  if (hasColumn(db, 'deliveries', 'mailbox_handle')) {
    db.exec(OUTSTANDING_MAILBOX_INDEX_SQL)
  }
  if (hasColumn(db, 'messages', 'created_at')) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_messages_crew_from
        ON messages(from_handle, julianday(created_at), to_handle, sequence) WHERE type <> 'heartbeat';
      CREATE INDEX IF NOT EXISTS idx_messages_crew_to
        ON messages(to_handle, julianday(created_at), from_handle, sequence) WHERE type <> 'heartbeat';
      CREATE INDEX IF NOT EXISTS idx_messages_chat_request_pair
        ON messages(from_handle, to_handle, created_at DESC, sequence DESC)
        WHERE type IN ('question', 'handoff') AND substr(from_handle, 1, 16) = 'orca_session_id:';
      CREATE INDEX IF NOT EXISTS idx_messages_to_handle_sequence
        ON messages(to_handle, sequence DESC);
    `)
  }
  if (hasColumn(db, 'messages', 'run_id')) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_messages_run_to_handle_sequence
        ON messages(run_id, to_handle, sequence DESC);
    `)
  }
  if (hasColumn(db, 'dispatch_contexts', 'completed_at')) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_dispatch_crew_recent
      ON dispatch_contexts(julianday(completed_at)) WHERE status NOT IN ('pending', 'dispatched');`)
  }
  if (hasColumn(db, 'dispatch_contexts', 'assignee_pane_key')) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_crew_dispatch_pane
      ON dispatch_contexts(assignee_pane_key) WHERE assignee_pane_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_crew_dispatch_leaf
      ON dispatch_contexts(${DISPATCH_PANE_KEY_MATCH_SUFFIX_SQL}) WHERE assignee_pane_key IS NOT NULL`)
  }
  if (hasColumn(db, 'remote_dispatch_attachments', 'terminal_handle')) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_crew_remote_handle ON remote_dispatch_attachments(terminal_handle);
      CREATE INDEX IF NOT EXISTS idx_crew_remote_pane ON remote_dispatch_attachments(pane_key);
      CREATE INDEX IF NOT EXISTS idx_crew_remote_leaf ON remote_dispatch_attachments(${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL}) WHERE pane_key IS NOT NULL;
    `)
  }
  if (hasColumn(db, 'worker_terminal_resources', 'pane_key')) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_crew_resource_leaf
      ON worker_terminal_resources(${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL}) WHERE pane_key IS NOT NULL`)
  }
  if (hasColumn(db, 'question_threads', 'status')) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_crew_pending_questions
      ON question_threads(message_id) WHERE status = 'pending'`)
  }
  const hasDeliveredAt = hasColumn(db, 'messages', 'delivered_at')
  if (hasDeliveredAt) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_messages_undelivered_inbox
        ON messages(to_handle, read, delivered_at, sequence)
    `)
  }
  if (hasColumn(db, 'messages', 'pointer_enter_pending')) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_messages_pending_pointer_enter
        ON messages(to_handle, sequence)
        WHERE read = 0 AND pointer_enter_pending > 0;
    `)
    if (hasColumn(db, 'messages', 'pointer_pty_id')) {
      // Working-title frames release one PTY's reservations, including already-read rows.
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_messages_pending_pointer_pty
          ON messages(pointer_pty_id) WHERE pointer_enter_pending > 0;
      `)
    }
  }

  if (
    !hasDeliveredAt ||
    !hasColumn(db, 'messages', 'run_id') ||
    !hasColumn(db, 'messages', 'delivery_contract')
  ) {
    return
  }
  if (hasColumn(db, 'messages', 'pointer_enter_pending')) {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_messages_undelivered_priority
      ON messages(to_handle, ${MAIL_PRIORITY_RANK_SQL}, sequence)
      WHERE read = 0 AND delivered_at IS NULL AND pointer_enter_pending = 0
        AND delivery_contract = 'current_delivery';
      DROP INDEX IF EXISTS idx_messages_mail_wake_candidate;
      DROP INDEX IF EXISTS idx_messages_undelivered_urgent`)
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_messages_undelivered_direct_run
      ON messages(run_id, to_handle, sequence)
      WHERE read = 0 AND delivered_at IS NULL
        AND delivery_contract = 'current_delivery';
    CREATE INDEX IF NOT EXISTS idx_messages_unread_current_inbox
      ON messages(to_handle, sequence)
      WHERE read = 0 AND delivery_contract = 'current_delivery';
    CREATE INDEX IF NOT EXISTS idx_messages_unread_priority
      ON messages(to_handle, ${MAIL_PRIORITY_RANK_SQL}, sequence)
      WHERE read = 0 AND delivery_contract = 'current_delivery';
    CREATE INDEX IF NOT EXISTS idx_messages_unread_typed_priority
      ON messages(to_handle, type, ${MAIL_PRIORITY_RANK_SQL}, sequence)
      WHERE read = 0 AND delivery_contract = 'current_delivery'
        AND priority IN ('urgent', 'high');
    CREATE INDEX IF NOT EXISTS idx_messages_unread_current_inbox_type
      ON messages(to_handle, type, sequence)
      WHERE read = 0 AND delivery_contract = 'current_delivery';
    CREATE INDEX IF NOT EXISTS idx_messages_unread_current_run_type
      ON messages(run_id, to_handle, type, sequence)
      WHERE read = 0 AND delivery_contract = 'current_delivery';
  `)
}

// Probe sqlite_master's CHECK to verify heartbeat support without rebuilding.
export function messagesTypeCheckAllowsHeartbeat(db: Database.Database): boolean {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'")
    .get()
  return typeof row?.sql === 'string' && row.sql.includes("'heartbeat'")
}

export function messagesTypeCheckAllowsQuestion(db: Database.Database): boolean {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'")
    .get()
  return typeof row?.sql === 'string' && row.sql.includes("'question'")
}
