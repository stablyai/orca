import type { OrchestrationDb } from '../orchestration-db'
import { createCoreTablesSql } from './create-core-tables-sql'
import { createGraphTablesSql } from './create-graph-tables-sql'
import { DERIVED_DELIVERY_SCHEMA_SQL } from './migrate-v41'
import { REMOVED_WORK_SCHEMA_SQL } from '../reset/removed-orchestration-work-store'
import { BOT_REQUEST_SCHEMA_SQL } from '../bot-requests/bot-request-store'
import { BOT_REQUEST_OUTCOME_SCHEMA_SQL } from '../bot-requests/bot-request-outcomes'
import { BOT_CONVERSATION_ACTS_FOR_SCHEMA_SQL } from '../bot-requests/bot-conversation-acts-for-store'
import { BOT_RUN_RESEND_SCHEMA_SQL } from '../bot-requests/bot-run-resend-store'
import { MAIL_WAKE_ATTEMPT_SCHEMA_SQL } from '../messages/mail-wake-attempt-store'
import { REMOTE_OWNED_SCHEMA_SQL } from '../remote-owned/remote-owned-schema-sql'
import { PEER_RUN_SCHEMA_SQL } from '../peer-runs/peer-run-queue-sql'
import { WORKER_PRESENCE_SCHEMA_SQL } from '../worker-presence/worker-presence-store'
import { PAIRED_SERVER_ASKS_SCHEMA_SQL } from '../federation/paired-server-asks-store'
import { WORKER_BOUND_TERMINAL_SCHEMA_SQL } from '../worker-terminal/worker-bound-terminals'

export function createTables(this: OrchestrationDb): void {
  this.db.exec(
    `${createCoreTablesSql()}\n${createGraphTablesSql()}\n${REMOVED_WORK_SCHEMA_SQL}\n${BOT_REQUEST_SCHEMA_SQL}\n${BOT_REQUEST_OUTCOME_SCHEMA_SQL}\n${BOT_CONVERSATION_ACTS_FOR_SCHEMA_SQL}\n${BOT_RUN_RESEND_SCHEMA_SQL}\n${MAIL_WAKE_ATTEMPT_SCHEMA_SQL}\n${REMOTE_OWNED_SCHEMA_SQL}\n${PEER_RUN_SCHEMA_SQL}\n${WORKER_PRESENCE_SCHEMA_SQL}\n${PAIRED_SERVER_ASKS_SCHEMA_SQL}\n${WORKER_BOUND_TERMINAL_SCHEMA_SQL}`
  )
  // Unreleased builds saved each send's fence as NOT NULL; nothing reads it, and new rows carry none.
  if (this.hasColumn('structured_mail_sends', 'fence')) {
    this.db.exec('ALTER TABLE structured_mail_sends DROP COLUMN fence')
  }
  // Unreleased builds of remote-owned workers kept an orphan-lookup fence on placements and had no settled-here mark.
  for (const column of ['reserved_by_runtime', 'outcome_unknown']) {
    if (this.hasColumn('remote_placements', column)) {
      this.db.exec(`ALTER TABLE remote_placements DROP COLUMN ${column}`)
    }
  }
  if (!this.hasColumn('remote_run_links', 'server_name')) {
    this.db.exec('ALTER TABLE remote_run_links ADD COLUMN server_name TEXT')
  }
  if (!this.hasColumn('remote_placements', 'never_sent_at')) {
    this.db.exec('ALTER TABLE remote_placements ADD COLUMN never_sent_at TEXT')
  }
  if (!this.hasColumn('remote_placements', 'send_attempt')) {
    this.db.exec('ALTER TABLE remote_placements ADD COLUMN send_attempt INTEGER NOT NULL DEFAULT 1')
  }
  if (!this.hasColumn('remote_dispatches', 'task_settled_here')) {
    this.db.exec(
      'ALTER TABLE remote_dispatches ADD COLUMN task_settled_here INTEGER NOT NULL DEFAULT 0'
    )
  }
  const addedTerminalRetained = !this.hasColumn('remote_dispatches', 'terminal_retained')
  for (const [table, column, type] of [
    ['remote_placements', 'creator_orca_session_id', 'TEXT'],
    ['remote_placements', 'creator_pane_key', 'TEXT'],
    ['remote_placements', 'creator_handle', 'TEXT'],
    ['remote_placements', 'creator_turn_source', 'TEXT'],
    ['remote_placements', 'asker_unproven', 'INTEGER NOT NULL DEFAULT 0'],
    ['remote_placements', 'bot_id', 'TEXT'],
    ['remote_dispatches', 'creator_orca_session_id', 'TEXT'],
    ['remote_dispatches', 'creator_pane_key', 'TEXT'],
    ['remote_dispatches', 'creator_handle', 'TEXT'],
    ['remote_dispatches', 'creator_turn_source', 'TEXT'],
    ['remote_dispatches', 'asker_proven', 'INTEGER NOT NULL DEFAULT 0'],
    ['remote_dispatches', 'worktree_id', 'TEXT'],
    ['remote_dispatches', 'bot_id', 'TEXT'],
    ['remote_dispatches', 'terminal_retained', 'INTEGER NOT NULL DEFAULT 0'],
    ['peer_runs', 'bot_id', 'TEXT'],
    ['peer_runs', 'bot_label', 'TEXT'],
    ['peer_runs', 'bot_worker_limit', 'INTEGER'],
    ['peer_runs', 'bot_worker_limit_revision', 'INTEGER NOT NULL DEFAULT 0'],
    ['remote_follow_up_holds', 'attempt_generation', 'INTEGER NOT NULL DEFAULT 0']
  ] as const) {
    if (!this.hasColumn(table, column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
    }
  }
  if (addedTerminalRetained) {
    this.db.exec(`
      DROP INDEX IF EXISTS idx_remote_dispatches_bot_id;
      DROP INDEX IF EXISTS idx_remote_dispatches_legacy_active;
    `)
  }
  // After the columns exist: a chat's tree finds its remote Dispatches as it finds its local ones,
  // and Bot concurrency admission scans only active remote placements/dispatches.
  this.db.exec(`
    CREATE INDEX IF NOT EXISTS idx_remote_dispatches_creator_session
      ON remote_dispatches(creator_orca_session_id);
    CREATE INDEX IF NOT EXISTS idx_remote_dispatches_creator_pane
      ON remote_dispatches(creator_pane_key);
    CREATE INDEX IF NOT EXISTS idx_remote_placements_bot_id
      ON remote_placements(bot_id)
      WHERE bot_id IS NOT NULL AND state = 'reserved';
    CREATE INDEX IF NOT EXISTS idx_remote_placements_legacy_reserved
      ON remote_placements(state)
      WHERE bot_id IS NULL AND state = 'reserved';
    CREATE INDEX IF NOT EXISTS idx_remote_dispatches_bot_id
      ON remote_dispatches(bot_id)
      WHERE bot_id IS NOT NULL
        AND task_settled_here <> 2
        AND (
          terminal_retained = 1
          OR (worker_state IS NULL AND status IN ('pending', 'dispatched'))
          OR (worker_state IS NOT NULL AND worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned'))
        );
    CREATE INDEX IF NOT EXISTS idx_remote_dispatches_legacy_active
      ON remote_dispatches(task_settled_here)
      WHERE bot_id IS NULL
        AND task_settled_here <> 2
        AND (
          terminal_retained = 1
          OR (worker_state IS NULL AND status IN ('pending', 'dispatched'))
          OR (worker_state IS NOT NULL AND worker_state NOT IN ('succeeded', 'failed', 'stopped', 'abandoned'))
        );
  `)
  if (this.hasColumn('dispatch_contexts', 'bot_id')) {
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_dispatch_bot_id
        ON dispatch_contexts(bot_id) WHERE bot_id IS NOT NULL;
    `)
  }
  if (this.hasColumn('worker_dispatches', 'replaces_dispatch_id')) {
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_worker_dispatches_replaces
        ON worker_dispatches(replaces_dispatch_id)
        WHERE replaces_dispatch_id IS NOT NULL AND state IN ('starting', 'start_unknown');
    `)
  }
  this.createMailboxDeliveryIndexesIfPossible()
  this.db.exec(DERIVED_DELIVERY_SCHEMA_SQL)
}

export type CreateTablesMethods = {
  createTables: typeof createTables
}

export function attachCreateTables(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createTables
  })
}
