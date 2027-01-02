import { hasColumn, createMailboxDeliveryIndexesIfPossible } from './schema-column-probes'
import {
  migrateLegacyContractStorage,
  migrateLegacySchedulerLossProvenance
} from './migrate-legacy-contract-storage'
import { backfillLegacyQuestionThreads } from './backfill-legacy-question-threads'
import { migrateMutationReceiptCapacity } from '../mutation-receipts/mutation-receipt-capacity'
import {
  DISPATCH_PANE_KEY_MATCH_SUFFIX_SQL,
  REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL
} from '../pane-key-match'
import type Database from '../../../../sqlite/sync-database'
import { potentiallyLiveRemoteAttachmentSql } from '../federation/remote-attachment-liveness'
import { backfillWorkerTerminalResources } from '../worker-terminal/backfill-worker-terminal-resources'

export function applySchemaMigrationsV13ToV30(db: Database.Database, current: number): void {
  if (current < 13 && !hasColumn(db, 'worker_dispatches', 'runtime_epoch')) {
    db.exec('ALTER TABLE worker_dispatches ADD COLUMN runtime_epoch TEXT')
  }
  if (current < 14) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS federated_dispatches (
          dispatch_id             TEXT PRIMARY KEY,
          environment_id          TEXT NOT NULL,
          environment_name        TEXT NOT NULL,
          peer_fingerprint        TEXT NOT NULL,
          remote_runtime_epoch    TEXT,
          protocol_version        INTEGER NOT NULL DEFAULT 1,
          remote_worktree_id      TEXT,
          remote_terminal_handle  TEXT,
          to_home_imported_sequence INTEGER NOT NULL DEFAULT 0,
          to_home_acknowledged_sequence INTEGER NOT NULL DEFAULT 0,
          created_at              TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at              TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS remote_dispatch_attachments (
          dispatch_id             TEXT PRIMARY KEY,
          task_id                 TEXT NOT NULL,
          home_peer_fingerprint   TEXT NOT NULL,
          protocol_version        INTEGER NOT NULL DEFAULT 1,
          runtime_epoch           TEXT NOT NULL,
          capability_hash         TEXT,
          pane_key                TEXT,
          process_incarnation     TEXT,
          state                   TEXT NOT NULL DEFAULT 'starting'
            CHECK(state IN (
              'starting', 'ready', 'start_unknown', 'failed', 'succeeded',
              'stopping', 'stop_unknown', 'stopped', 'abandoned'
            )),
          stage                   TEXT NOT NULL DEFAULT 'accepted',
          worktree_id             TEXT,
          terminal_handle         TEXT,
          setup_state             TEXT NOT NULL DEFAULT 'not_applicable',
          effects                 TEXT NOT NULL DEFAULT '[]',
          residual_resources      TEXT NOT NULL DEFAULT '[]',
          to_worker_imported_sequence INTEGER NOT NULL DEFAULT 0,
          last_error              TEXT,
          created_at              TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at              TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `)
  }
  if (current < 15) {
    if (!hasColumn(db, 'federated_dispatches', 'to_home_imported_sequence')) {
      db.exec(
        'ALTER TABLE federated_dispatches ADD COLUMN to_home_imported_sequence INTEGER NOT NULL DEFAULT 0'
      )
    }
    if (!hasColumn(db, 'remote_dispatch_attachments', 'to_worker_imported_sequence')) {
      db.exec(
        'ALTER TABLE remote_dispatch_attachments ADD COLUMN to_worker_imported_sequence INTEGER NOT NULL DEFAULT 0'
      )
    }
    db.exec(`
        CREATE TABLE IF NOT EXISTS federation_relay_items (
          dispatch_id   TEXT NOT NULL,
          direction     TEXT NOT NULL CHECK(direction IN ('to_home', 'to_worker')),
          sequence      INTEGER NOT NULL,
          message_id    TEXT NOT NULL,
          kind          TEXT NOT NULL,
          payload       TEXT NOT NULL,
          byte_count    INTEGER NOT NULL,
          acked_at      TEXT,
          created_at    TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (dispatch_id, direction, sequence),
          UNIQUE (dispatch_id, direction, message_id)
        );
        CREATE INDEX IF NOT EXISTS idx_federation_relay_pending
          ON federation_relay_items(dispatch_id, direction, acked_at, sequence);
      `)
  }
  if (current < 16) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS remote_questions (
          message_id        TEXT PRIMARY KEY,
          dispatch_id       TEXT NOT NULL,
          status            TEXT NOT NULL DEFAULT 'pending'
            CHECK(status IN ('pending', 'answered', 'closed')),
          answer_message_id TEXT,
          answer_body       TEXT,
          created_at        TEXT NOT NULL DEFAULT (datetime('now')),
          answered_at       TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_remote_questions_dispatch_status
          ON remote_questions(dispatch_id, status);
      `)
  }
  if (current < 17 && !hasColumn(db, 'remote_dispatch_attachments', 'protocol_version')) {
    db.exec(
      'ALTER TABLE remote_dispatch_attachments ADD COLUMN protocol_version INTEGER NOT NULL DEFAULT 1'
    )
  }
  if (current < 19) {
    migrateLegacyContractStorage(db)
  }
  if (current < 20) {
    backfillLegacyQuestionThreads(db)
  }
  if (current < 21) {
    migrateLegacySchedulerLossProvenance(db)
  }
  if (current < 22) {
    db.exec(`
        CREATE INDEX IF NOT EXISTS idx_dispatch_assignee_handle
          ON dispatch_contexts(assignee_handle);
      `)
  }
  if (current < 23) {
    backfillWorkerTerminalResources(db)
  }
  if (current < 24) {
    if (!hasColumn(db, 'tasks', 'created_by_pane_key')) {
      db.exec('ALTER TABLE tasks ADD COLUMN created_by_pane_key TEXT')
    }
    if (!hasColumn(db, 'tasks', 'created_by_process_incarnation')) {
      db.exec('ALTER TABLE tasks ADD COLUMN created_by_process_incarnation TEXT')
    }
    if (!hasColumn(db, 'tasks', 'created_by_run_generation')) {
      db.exec('ALTER TABLE tasks ADD COLUMN created_by_run_generation INTEGER')
    }
  }
  if (current < 25) {
    db.exec(`
        CREATE INDEX IF NOT EXISTS idx_dispatch_active_assignee_handle
          ON dispatch_contexts(assignee_handle)
          WHERE assignee_handle IS NOT NULL AND status IN ('pending', 'dispatched');
      `)
  }
  if (current < 26) {
    migrateMutationReceiptCapacity(db)
  }
  if (current < 27 && !hasColumn(db, 'federated_dispatches', 'to_home_acknowledged_sequence')) {
    db.exec(
      'ALTER TABLE federated_dispatches ADD COLUMN to_home_acknowledged_sequence INTEGER NOT NULL DEFAULT 0'
    )
  }
  if (current < 28) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS mutation_caller_identities (
          transport           TEXT PRIMARY KEY,
          caller_fingerprint  TEXT NOT NULL UNIQUE
        );
      `)
  }
  // Operator close and crash shared diagnostic text; persist termination_reason for reliable attribution (STA-4603).
  if (current < 29 && !hasColumn(db, 'dispatch_contexts', 'termination_reason')) {
    db.exec('ALTER TABLE dispatch_contexts ADD COLUMN termination_reason TEXT')
  }
  if (current < 30) {
    if (!hasColumn(db, 'dispatch_contexts', 'depth')) {
      db.exec('ALTER TABLE dispatch_contexts ADD COLUMN depth INTEGER NOT NULL DEFAULT 1')
    }
    if (!hasColumn(db, 'remote_dispatch_attachments', 'depth')) {
      db.exec('ALTER TABLE remote_dispatch_attachments ADD COLUMN depth INTEGER NOT NULL DEFAULT 1')
    }
    // Recreate partial indexes because IF NOT EXISTS cannot widen their old predicates.
    db.exec(`
        DROP INDEX IF EXISTS idx_remote_dispatch_attachments_active_pane;
        DROP INDEX IF EXISTS idx_remote_dispatch_attachments_active_pane_suffix;
        CREATE INDEX IF NOT EXISTS idx_remote_dispatch_attachments_active_pane
          ON remote_dispatch_attachments(pane_key)
          WHERE ${potentiallyLiveRemoteAttachmentSql()};
        CREATE INDEX IF NOT EXISTS idx_remote_dispatch_attachments_active_pane_suffix
          ON remote_dispatch_attachments(${REMOTE_ATTACHMENT_PANE_KEY_MATCH_SUFFIX_SQL})
          WHERE ${potentiallyLiveRemoteAttachmentSql()}
            AND pane_key IS NOT NULL;
      `)
  }
  if (current < 31) {
    const dispatchColumns = [
      ['retry_of_dispatch_id', 'TEXT'],
      ['creator_dispatch_id', 'TEXT'],
      ['host_scope', 'TEXT']
    ] as const
    for (const [column, definition] of dispatchColumns) {
      if (!hasColumn(db, 'dispatch_contexts', column)) {
        db.exec(`ALTER TABLE dispatch_contexts ADD COLUMN ${column} ${definition}`)
      }
    }
    for (const column of ['endpoint_id', 'endpoint_incarnation'] as const) {
      if (!hasColumn(db, 'worker_terminal_resources', column)) {
        db.exec(`ALTER TABLE worker_terminal_resources ADD COLUMN ${column} TEXT`)
      }
    }
  }
  if (current < 32) {
    const resourceColumns = [
      ['recovery_attempt_count', 'INTEGER NOT NULL DEFAULT 0'],
      ['last_recovery_at', 'TEXT']
    ] as const
    for (const [column, definition] of resourceColumns) {
      if (!hasColumn(db, 'worker_terminal_resources', column)) {
        db.exec(`ALTER TABLE worker_terminal_resources ADD COLUMN ${column} ${definition}`)
      }
    }
  }
  db.exec(`
      CREATE INDEX IF NOT EXISTS idx_dispatch_assignee_pane_leaf
        ON dispatch_contexts(${DISPATCH_PANE_KEY_MATCH_SUFFIX_SQL})
        WHERE assignee_pane_key IS NOT NULL AND status IN ('pending', 'dispatched');
      CREATE INDEX IF NOT EXISTS idx_dispatch_active_run_assignee_handle
        ON dispatch_contexts(run_id, assignee_handle)
        WHERE assignee_handle IS NOT NULL AND status IN ('pending', 'dispatched');
      CREATE INDEX IF NOT EXISTS idx_dispatch_active_run_pane_leaf
        ON dispatch_contexts(run_id, ${DISPATCH_PANE_KEY_MATCH_SUFFIX_SQL})
        WHERE assignee_pane_key IS NOT NULL AND status IN ('pending', 'dispatched');
      CREATE INDEX IF NOT EXISTS idx_dispatch_active_assignee_pane_key
        ON dispatch_contexts(assignee_pane_key)
        WHERE assignee_pane_key IS NOT NULL AND status IN ('pending', 'dispatched');
    `)
  createMailboxDeliveryIndexesIfPossible(db)
}
