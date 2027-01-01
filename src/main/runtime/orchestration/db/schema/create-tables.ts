import type Database from '../../../../sqlite/sync-database'
import { hasColumn, createMailboxDeliveryIndexesIfPossible } from './schema-column-probes'
import { createCoreTablesSql } from './create-core-tables-sql'
import { createGraphTablesSql } from './create-graph-tables-sql'
import { DERIVED_DELIVERY_SCHEMA_SQL } from './migrate-v41'
import { REMOVED_WORK_SCHEMA_SQL } from '../reset/removed-orchestration-work-store'
import { BOT_REQUEST_SCHEMA_SQL } from '../bot-requests/bot-request-store'
import { BOT_REQUEST_OUTCOME_SCHEMA_SQL } from '../bot-requests/bot-request-outcomes'
import { BOT_REQUEST_PENDING_NOTICE_SCHEMA_SQL } from '../bot-requests/bot-request-pending-notices-schema'
import { BOT_CONVERSATION_ACTS_FOR_SCHEMA_SQL } from '../bot-requests/bot-conversation-acts-for-store'
import { BOT_CHAT_SHARE_SCHEMA_SQL } from '../bot-requests/bot-chat-share-store'
import { BOT_RUN_RESEND_SCHEMA_SQL } from '../bot-requests/bot-run-resend-store'
import { MAIL_WAKE_ATTEMPT_SCHEMA_SQL } from '../messages/mail-wake-attempt-store'
import { REMOTE_OWNED_SCHEMA_SQL } from '../remote-owned/remote-owned-schema-sql'
import { PEER_RUN_SCHEMA_SQL } from '../peer-runs/peer-run-queue-sql'
import { WORKER_PRESENCE_SCHEMA_SQL } from '../worker-presence/worker-presence-store'
import { PAIRED_SERVER_ASKS_SCHEMA_SQL } from '../federation/paired-server-asks-store'
import { REPLACED_CLIENT_PAIRINGS_SCHEMA_SQL } from '../federation/replaced-client-pairings-store'
import { WORKER_BOUND_TERMINAL_SCHEMA_SQL } from '../worker-terminal/worker-bound-terminals'

export function createTables(db: Database.Database): void {
  db.exec(
    `${createCoreTablesSql()}\n${createGraphTablesSql()}\n${REMOVED_WORK_SCHEMA_SQL}\n${BOT_REQUEST_SCHEMA_SQL}\n${BOT_REQUEST_OUTCOME_SCHEMA_SQL}\n${BOT_REQUEST_PENDING_NOTICE_SCHEMA_SQL}\n${BOT_CONVERSATION_ACTS_FOR_SCHEMA_SQL}\n${BOT_CHAT_SHARE_SCHEMA_SQL}\n${BOT_RUN_RESEND_SCHEMA_SQL}\n${MAIL_WAKE_ATTEMPT_SCHEMA_SQL}\n${REMOTE_OWNED_SCHEMA_SQL}\n${PEER_RUN_SCHEMA_SQL}\n${WORKER_PRESENCE_SCHEMA_SQL}\n${PAIRED_SERVER_ASKS_SCHEMA_SQL}\n${REPLACED_CLIENT_PAIRINGS_SCHEMA_SQL}\n${WORKER_BOUND_TERMINAL_SCHEMA_SQL}`
  )
  // Unreleased builds saved each send's fence as NOT NULL; nothing reads it, and new rows carry none.
  if (hasColumn(db, 'structured_mail_sends', 'fence')) {
    db.exec('ALTER TABLE structured_mail_sends DROP COLUMN fence')
  }
  // Unreleased builds of remote-owned workers kept an orphan-lookup fence on placements and had no settled-here mark.
  for (const column of ['reserved_by_runtime', 'outcome_unknown']) {
    if (hasColumn(db, 'remote_placements', column)) {
      db.exec(`ALTER TABLE remote_placements DROP COLUMN ${column}`)
    }
  }
  if (!hasColumn(db, 'bot_conversation_acts_for', 'list_holder')) {
    db.exec('ALTER TABLE bot_conversation_acts_for ADD COLUMN list_holder TEXT')
  }
  if (!hasColumn(db, 'bot_conversation_acts_for', 'automation_id')) {
    db.exec('ALTER TABLE bot_conversation_acts_for ADD COLUMN automation_id TEXT')
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_bot_conversation_acts_for_list_holder ON bot_conversation_acts_for(list_holder) WHERE list_holder IS NOT NULL'
  )
  if (!hasColumn(db, 'bot_request_outcomes', 'ended_at')) {
    db.exec('ALTER TABLE bot_request_outcomes ADD COLUMN ended_at TEXT')
  }
  if (!hasColumn(db, 'remote_run_links', 'server_name')) {
    db.exec('ALTER TABLE remote_run_links ADD COLUMN server_name TEXT')
  }
  if (!hasColumn(db, 'remote_placements', 'never_sent_at')) {
    db.exec('ALTER TABLE remote_placements ADD COLUMN never_sent_at TEXT')
  }
  if (!hasColumn(db, 'remote_placements', 'send_attempt')) {
    db.exec('ALTER TABLE remote_placements ADD COLUMN send_attempt INTEGER NOT NULL DEFAULT 1')
  }
  if (!hasColumn(db, 'remote_dispatches', 'task_settled_here')) {
    db.exec('ALTER TABLE remote_dispatches ADD COLUMN task_settled_here INTEGER NOT NULL DEFAULT 0')
  }
  for (const [table, column] of [
    ['bot_conversation_acts_for', 'new_chat_id'],
    ['remote_placements', 'creator_orca_session_id'],
    ['remote_placements', 'creator_pane_key'],
    ['remote_dispatches', 'creator_orca_session_id'],
    ['remote_dispatches', 'creator_pane_key'],
    ['remote_placements', 'creator_handle'],
    ['remote_placements', 'creator_turn_source'],
    ['remote_dispatches', 'creator_handle'],
    ['remote_dispatches', 'creator_turn_source'],
    ['remote_dispatches', 'worktree_id'],
    ['remote_dispatches', 'dispatched_at'],
    ['remote_dispatches', 'completed_at'],
    ['remote_dispatches', 'progress_note'],
    ['remote_dispatches', 'progress_updated_at'],
    ['remote_placements', 'origin_ref'],
    ['remote_dispatches', 'origin_ref'],
    ['remote_dispatches', 'follow_up_of_dispatch_id'],
    ['remote_owned_questions', 'held_by']
  ] as const) {
    if (!hasColumn(db, table, column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`)
    }
  }
  for (const [table, column] of [
    ['remote_placements', 'asker_unproven'],
    ['remote_dispatches', 'asker_proven']
  ] as const) {
    if (!hasColumn(db, table, column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`)
    }
  }
  // After the columns exist: a chat's tree finds its remote Dispatches as it finds its local ones.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_remote_dispatches_creator_session
      ON remote_dispatches(creator_orca_session_id);
    CREATE INDEX IF NOT EXISTS idx_remote_dispatches_creator_pane
      ON remote_dispatches(creator_pane_key);
    CREATE INDEX IF NOT EXISTS idx_remote_dispatches_follow_up
      ON remote_dispatches(follow_up_of_dispatch_id) WHERE follow_up_of_dispatch_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_remote_questions_dispatch
      ON remote_owned_questions(dispatch_id);
    CREATE INDEX IF NOT EXISTS idx_remote_dispatches_active_creator_session
      ON remote_dispatches(creator_orca_session_id)
      WHERE status IN ('pending', 'dispatched') AND (task_settled_here = 0 OR stop_owed = 1)
        AND (worker_state IS NULL OR worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned'));
  `)
  createMailboxDeliveryIndexesIfPossible(db)
  db.exec(DERIVED_DELIVERY_SCHEMA_SQL)
}
