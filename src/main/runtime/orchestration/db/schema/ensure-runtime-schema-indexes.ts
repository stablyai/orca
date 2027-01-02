import type Database from '../../../../sqlite/sync-database'
import { RUN_PANE_KEY_MATCH_SUFFIX_SQL } from '../pane-key-match'
import { STARTING_WORKER_TERMINAL_INDEX_SQL } from '../worker-dispatch/worker-terminal-claim'
import { WORKER_DISPATCH_WORKTREE_INDEX_SQL } from '../worker-dispatch/worker-created-worktrees'
import { UNRELEASED_MINTED_WORKER_TERMINAL_SQL } from '../worker-terminal/worker-terminal-still-owned-listing'
import { CURRENT_WORKER_TERMINAL_RESOURCE_INDEXES_SQL } from '../worker-terminal/worker-terminal-resource-selection'
import { RETIRE_ALLOW_REASON_MAIL_TRIGGER_SQL } from '../messages/approval-reason-mail'
import { WORKER_USAGE_HISTORY_SCHEMA_SQL } from '../../workers/usage/worker-usage-history-schema'

/** Ensures late-added text columns exist on tables whose migrations ran earlier. */
export function ensurePostMigrationColumns(db: Database.Database): void {
  for (const [table, columns] of [
    // reply_to: the message a reply answers, when its sender named one.
    [
      'messages',
      [
        'answer_sender_snapshot',
        'reply_to',
        'whole_offer_operation_id',
        'redirected_dispatch_id',
        'taken_for_dispatch_id'
      ]
    ],
    ['federation_relay_items', ['answer_sender_report']],
    ['message_dispatch_provenance', ['sender_snapshot']],
    ['peer_mail_messages', ['teammate_asker']],
    // usage: the worker's tokens over this Dispatch as JSON, once collected after it settled.
    // turn_started_at: when its chat's agent was handed its task, after any wait behind a busy chat.
    [
      'dispatch_contexts',
      ['creator_answer_delivery_id', 'handoff_message_id', 'usage', 'turn_started_at']
    ]
  ] as const) {
    const existing = new Set(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((row) => row.name)
    )
    for (const column of columns) {
      if (!existing.has(column)) {
        db.exec(
          table === 'messages' && column === 'whole_offer_operation_id'
            ? `BEGIN IMMEDIATE;
               ALTER TABLE ${table} ADD COLUMN ${column} TEXT;
               UPDATE messages SET whole_offer_operation_id =
                 (SELECT s.operation_id FROM structured_mail_sends s
                   WHERE s.message_id = messages.id
                   ORDER BY s.minted_at_ms ASC
                   LIMIT 1)
               WHERE id IN (SELECT message_id FROM structured_mail_sends);
               COMMIT;`
            : `ALTER TABLE ${table} ADD COLUMN ${column} TEXT`
        )
      }
    }
  }
}

/** Installs runtime indexes and mail triggers that must exist regardless of how the DB file was created. */
export function ensureRuntimeIndexesAndTriggers(db: Database.Database): void {
  db.exec(`
    DROP INDEX IF EXISTS idx_dispatch_creator_account_work; DROP INDEX IF EXISTS idx_worker_terminal_resources_unreleased_minted;
    CREATE INDEX IF NOT EXISTS idx_dispatch_contexts_run ON dispatch_contexts(run_id);
    CREATE INDEX IF NOT EXISTS idx_dispatch_contexts_active_incarnation
      ON dispatch_contexts(process_incarnation, status)
      WHERE process_incarnation IS NOT NULL AND status IN ('pending', 'dispatched');
    CREATE INDEX IF NOT EXISTS idx_question_threads_run ON question_threads(run_id);
    CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_origin
      ON worker_terminal_resources(origin_dispatch_id);
    CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_sweepable_minted
      ON worker_terminal_resources(owner_dispatch_id) WHERE ${UNRELEASED_MINTED_WORKER_TERMINAL_SQL};
    CREATE INDEX IF NOT EXISTS idx_attempt_observation_facts_task
      ON attempt_observation_facts(task_id);
    CREATE INDEX IF NOT EXISTS idx_message_dispatch_provenance_dispatch
      ON message_dispatch_provenance(dispatch_id);
    CREATE INDEX IF NOT EXISTS idx_peer_questions_out_thread
      ON peer_questions_out(conversation_id, COALESCE(thread_id, message_id), awaiting);
    CREATE INDEX IF NOT EXISTS idx_remote_run_links_run ON remote_run_links(run_id);
    CREATE INDEX IF NOT EXISTS idx_remote_placements_run ON remote_placements(run_id);
    CREATE INDEX IF NOT EXISTS idx_worker_dispatches_agent_terminal_handle
      ON worker_dispatches(agent_terminal_handle) WHERE agent_terminal_handle IS NOT NULL;
    ${STARTING_WORKER_TERMINAL_INDEX_SQL};
    ${WORKER_DISPATCH_WORKTREE_INDEX_SQL};
    CREATE INDEX IF NOT EXISTS idx_remote_dispatch_attachments_worktree
      ON remote_dispatch_attachments(worktree_id) WHERE worktree_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_attempt_observation_facts_liveness
      ON attempt_observation_facts(dispatch_id) WHERE facet = 'liveness';
    CREATE INDEX IF NOT EXISTS idx_dispatch_creator_mailbox_work
      ON dispatch_contexts(creator_dispatch_id, status);
    CREATE INDEX IF NOT EXISTS idx_dispatch_active_task ON dispatch_contexts(task_id) WHERE status IN ('pending', 'dispatched');
    CREATE INDEX IF NOT EXISTS idx_dispatch_active_creator_orca_session
      ON dispatch_contexts(creator_orca_session_id) WHERE status IN ('pending', 'dispatched');
    CREATE INDEX IF NOT EXISTS idx_runs_current_coordinator_handle ON runs(coordinator_handle);
    CREATE INDEX IF NOT EXISTS idx_runs_created ON runs(created_at, id);
    -- Named by INDEXED BY in the auto-release deadline read, so it must exist however the file was made.
    CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_auto_release
      ON worker_terminal_resources(auto_release_at) WHERE auto_release_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_dispatch_contexts_follow_up_mail
      ON dispatch_contexts(follow_up_mail_at) WHERE follow_up_mail_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_runs_current_pane_exact
      ON runs(coordinator_pane_key) WHERE legacy = 0 AND coordinator_pane_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_runs_current_pane_leaf
      ON runs(${RUN_PANE_KEY_MATCH_SUFFIX_SQL})
      WHERE legacy = 0 AND coordinator_pane_key IS NOT NULL
        AND instr(coordinator_pane_key, ':') > 1;
    CREATE INDEX IF NOT EXISTS idx_messages_native_account_work
      ON messages(run_id, to_handle, type)
      WHERE read = 0 AND delivered_at IS NULL AND delivery_contract <> 'audit_only';
    CREATE INDEX IF NOT EXISTS idx_messages_native_direct_work
      ON messages(to_handle, type)
      WHERE read = 0 AND delivered_at IS NULL AND delivery_contract <> 'audit_only';
    -- Fills from new takes only: an index on messages would first be built over every old message.
    CREATE TABLE IF NOT EXISTS redirected_mail_takes (
      message_id  TEXT PRIMARY KEY,
      dispatch_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_redirected_mail_takes_dispatch
      ON redirected_mail_takes(dispatch_id);
    CREATE TRIGGER IF NOT EXISTS trg_messages_redirected_mail_take
      AFTER UPDATE OF taken_for_dispatch_id ON messages WHEN NEW.taken_for_dispatch_id IS NOT NULL
    BEGIN
      INSERT OR IGNORE INTO redirected_mail_takes VALUES (NEW.id, NEW.taken_for_dispatch_id);
    END;
    CREATE INDEX IF NOT EXISTS idx_messages_stop_reports
      ON messages(run_id) WHERE id LIKE 'msg\\_stop\\_%' ESCAPE '\\';
    CREATE INDEX IF NOT EXISTS idx_messages_stop_reports_type_seq
      ON messages(type, sequence DESC) WHERE id LIKE 'msg\\_stop\\_%' ESCAPE '\\';
    CREATE INDEX IF NOT EXISTS idx_messages_unread_worker_reports
      ON messages(from_handle, run_id, sequence)
      WHERE read = 0
        AND delivery_contract <> 'audit_only'
        AND type IN ('worker_done', 'escalation', 'merge_ready', 'handoff', 'decision_gate', 'question');
    CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_worktree
      ON worker_terminal_resources(worktree_id) WHERE worktree_id IS NOT NULL;
    DROP INDEX IF EXISTS idx_worker_terminal_resources_handle;
    DROP INDEX IF EXISTS idx_worker_terminal_resources_handle_updated;
    DROP INDEX IF EXISTS idx_worker_terminal_resources_incarnation_updated;
    ${CURRENT_WORKER_TERMINAL_RESOURCE_INDEXES_SQL};
    -- Named by INDEXED BY in the dispatch-link joins, so they must exist however the file was made.
    CREATE INDEX IF NOT EXISTS idx_tasks_id_title
      ON tasks(id, task_title, display_name);
    CREATE INDEX IF NOT EXISTS idx_worker_dispatches_dispatch_worktree
      ON worker_dispatches(dispatch_id, worktree_id);
    CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_owner_worktree
      ON worker_terminal_resources(owner_dispatch_id, worktree_id);
    -- Named by INDEXED BY in listUnreadBotRequests and readChatHandoffs, so they must exist however the file was made.
    CREATE INDEX IF NOT EXISTS idx_bot_requests_to_bot
      ON bot_requests(to_bot_id, message_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_unread_id
      ON messages(id) WHERE read = 0;
    ${RETIRE_ALLOW_REASON_MAIL_TRIGGER_SQL}
    ${WORKER_USAGE_HISTORY_SCHEMA_SQL}
  `)
}
