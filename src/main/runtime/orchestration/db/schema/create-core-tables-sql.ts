import { ORCHESTRATION_LEGACY_RUN_ID as LEGACY_RUN_ID } from '../../../../../shared/orchestration/orchestration-rpc-contract'

export function createCoreTablesSql(): string {
  return `
-- Older builds installed this even on databases that now have reminders disabled.
-- Its reference to messages prevents a DROP/RENAME rebuild during migration.
DROP TRIGGER IF EXISTS retire_stale_item_reminder;

CREATE TABLE IF NOT EXISTS item_reminders (
  mail TEXT PRIMARY KEY, uid TEXT NOT NULL, event INTEGER NOT NULL, bot TEXT NOT NULL,
  facts TEXT NOT NULL, due INTEGER NOT NULL, delivery TEXT NOT NULL,
  covered_by TEXT, verification TEXT NOT NULL DEFAULT 'pending_verification', UNIQUE(uid,event)
);
CREATE INDEX IF NOT EXISTS item_reminders_due ON item_reminders(bot,delivery,due);
CREATE TABLE IF NOT EXISTS item_reply_receipts (
  mail TEXT NOT NULL, thread TEXT NOT NULL, turn TEXT NOT NULL, reply TEXT NOT NULL,
  message TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(thread,message), UNIQUE(reply)
);

CREATE TABLE IF NOT EXISTS runs (
  id                    TEXT PRIMARY KEY,
  objective             TEXT NOT NULL,
  home_database         TEXT NOT NULL DEFAULT 'this_database',
  coordinator_handle    TEXT,
  coordinator_pane_key  TEXT,
  -- Bare Orca session id the coordinator is addressed by, when it has one (today only structured
  -- sessions); for a /clear'd chat, its lineage root's.
  coordinator_orca_session_id TEXT,
  -- The consumer_generation coordinator_orca_session_id was written at; the id counts only while they
  -- are equal (run-coordinator-orca-session). So bump consumer_generation for a rebind or unbind only.
  coordinator_orca_session_id_generation INTEGER,
  consumer_generation   INTEGER NOT NULL DEFAULT 0,
  legacy                INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id            TEXT NOT NULL,
  run_id        TEXT NOT NULL DEFAULT '${LEGACY_RUN_ID}',
  delivery_contract TEXT NOT NULL DEFAULT 'current_delivery'
    CHECK(delivery_contract IN ('legacy_direct', 'current_delivery', 'audit_only')),
  from_handle   TEXT NOT NULL,
  to_handle     TEXT NOT NULL,
  subject       TEXT NOT NULL,
  body          TEXT NOT NULL DEFAULT '',
  type          TEXT NOT NULL DEFAULT 'status'
    CHECK(type IN (
      'status', 'dispatch', 'worker_done', 'merge_ready',
      'escalation', 'handoff', 'decision_gate', 'question', 'heartbeat'
    )),
  priority      TEXT NOT NULL DEFAULT 'normal'
    CHECK(priority IN ('normal', 'high', 'urgent')),
  thread_id     TEXT,
  payload       TEXT,
  read          INTEGER NOT NULL DEFAULT 0,
  sequence      INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  delivered_at  TEXT,
  sender_pane_key TEXT,
  pointer_enter_pending INTEGER NOT NULL DEFAULT 0,
  pointer_pty_id TEXT,
  pointer_process_incarnation TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_id ON messages(id);
CREATE INDEX IF NOT EXISTS idx_inbox ON messages(to_handle, read);
CREATE INDEX IF NOT EXISTS idx_thread ON messages(thread_id);
CREATE TABLE IF NOT EXISTS run_coordinator_handles (
  run_id          TEXT NOT NULL,
  terminal_handle TEXT NOT NULL,
  first_bound_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (run_id, terminal_handle)
);

CREATE INDEX IF NOT EXISTS idx_run_coordinator_handles_handle
  ON run_coordinator_handles(terminal_handle, run_id);

-- Handle-only on purpose; createRunCoordinatorAddressTriggers replaces both on every open with a
-- form that also remembers the coordinator's session address. This SQL runs before migrate, so it
-- must compile against a pre-v42 runs table: a trigger naming coordinator_orca_session_id there makes
-- the next INSERT INTO runs fail to prepare mid-migration.
CREATE TRIGGER IF NOT EXISTS trg_runs_remember_coordinator_insert
AFTER INSERT ON runs
WHEN NEW.legacy = 0 AND NEW.coordinator_handle IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO run_coordinator_handles (run_id, terminal_handle)
  VALUES (NEW.id, NEW.coordinator_handle);
END;

CREATE TRIGGER IF NOT EXISTS trg_runs_remember_coordinator_update
AFTER UPDATE OF coordinator_handle ON runs
WHEN NEW.legacy = 0 AND NEW.coordinator_handle IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO run_coordinator_handles (run_id, terminal_handle)
  VALUES (NEW.id, NEW.coordinator_handle);
END;

CREATE TRIGGER IF NOT EXISTS trg_runs_forget_coordinator_handles
AFTER DELETE ON runs
BEGIN
  DELETE FROM run_coordinator_handles WHERE run_id = OLD.id;
END;

CREATE TABLE IF NOT EXISTS deliveries (
  id                    TEXT PRIMARY KEY,
  run_id                TEXT NOT NULL,
  -- Default keeps a downgraded binary's column-less INSERT working against a v34 database.
  mailbox_handle        TEXT NOT NULL DEFAULT '',
  consumer_generation   INTEGER NOT NULL,
  message_ids           TEXT NOT NULL,
  status                TEXT NOT NULL DEFAULT 'outstanding'
    CHECK(status IN ('outstanding', 'acknowledged', 'fenced')),
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  acknowledged_at       TEXT
);

CREATE INDEX IF NOT EXISTS idx_deliveries_run_created
  ON deliveries(run_id, created_at);

CREATE TABLE IF NOT EXISTS mutation_receipts (
  caller_fingerprint  TEXT NOT NULL,
  request_id          TEXT NOT NULL,
  method              TEXT NOT NULL,
  payload_hash        TEXT NOT NULL,
  state               TEXT NOT NULL DEFAULT 'pending'
    CHECK(state IN ('pending', 'completed')),
  receipt             TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (caller_fingerprint, request_id)
);

CREATE TABLE IF NOT EXISTS mutation_caller_identities (
  transport           TEXT PRIMARY KEY,
  caller_fingerprint  TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS sent_session_request_publications (
  caller_fingerprint TEXT NOT NULL,
  request_id TEXT NOT NULL,
  publication TEXT NOT NULL,
  mail_nudged INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (caller_fingerprint, request_id),
  FOREIGN KEY (caller_fingerprint, request_id)
    REFERENCES mutation_receipts (caller_fingerprint, request_id) ON DELETE CASCADE
) WITHOUT ROWID;

-- Attempt evidence stays additive so old Task/Dispatch/worker CHECK enums remain wire-compatible.
CREATE TABLE IF NOT EXISTS attempt_observation_facts (
  id                    TEXT PRIMARY KEY,
  dispatch_id           TEXT NOT NULL,
  task_id               TEXT NOT NULL,
  sequence              INTEGER NOT NULL,
  authority_id          TEXT NOT NULL,
  authority_clock       TEXT NOT NULL,
  facet                 TEXT NOT NULL,
  payload               TEXT NOT NULL,
  source_observed_at    INTEGER,
  execution_received_at INTEGER,
  home_received_at      INTEGER NOT NULL,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(dispatch_id, sequence)
);

CREATE INDEX IF NOT EXISTS idx_attempt_observation_facts_projection
  ON attempt_observation_facts(dispatch_id, facet, sequence);

CREATE TABLE IF NOT EXISTS worker_dispatches (
  dispatch_id            TEXT PRIMARY KEY,
  runtime_epoch          TEXT,
  state                  TEXT NOT NULL DEFAULT 'starting'
    CHECK(state IN (
      'starting', 'ready', 'start_unknown', 'failed', 'succeeded',
      'stopping', 'stop_unknown', 'stopped', 'abandoned'
    )),
  stage                  TEXT NOT NULL DEFAULT 'accepted',
  worktree_id            TEXT,
  agent_terminal_handle  TEXT,
  setup_state            TEXT NOT NULL DEFAULT 'not_applicable',
  effects                TEXT NOT NULL DEFAULT '[]',
  residual_resources     TEXT NOT NULL DEFAULT '[]',
  start_options          TEXT NOT NULL DEFAULT '{}',
  last_error             TEXT,
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_worker_dispatches_recoverable
  ON worker_dispatches(dispatch_id)
  WHERE state IN ('starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown');

CREATE TABLE IF NOT EXISTS worker_terminal_resources (
  id                       TEXT PRIMARY KEY,
  origin_dispatch_id       TEXT NOT NULL,
  owner_dispatch_id        TEXT NOT NULL,
  prior_owner_dispatch_ids TEXT NOT NULL DEFAULT '[]',
  worktree_id              TEXT,
  terminal_handle          TEXT NOT NULL,
  pane_key                 TEXT,
  process_incarnation      TEXT,
  endpoint_id              TEXT,
  endpoint_incarnation     TEXT,
  host_scope               TEXT,
  ownership_state          TEXT NOT NULL DEFAULT 'owned'
    CHECK(ownership_state IN ('owned', 'transferred', 'user_owned', 'external', 'released')),
  release_state            TEXT NOT NULL DEFAULT 'not_requested'
    CHECK(release_state IN (
      'not_requested', 'retained', 'requested', 'releasing', 'released', 'unknown'
    )),
  retained_reason          TEXT,
  release_requested_at     TEXT,
  release_completed_at     TEXT,
  release_error            TEXT,
  recovery_attempt_count   INTEGER NOT NULL DEFAULT 0,
  last_recovery_at         TEXT,
  archive_source           TEXT,
  archive_status           TEXT,
  auto_release_at          TEXT,
  auto_release_dispatch_id TEXT,
  created_at               TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at               TEXT NOT NULL DEFAULT (datetime('now')),
  -- JSON: the agent conversation a closed worker reopens in (WorkerResumeSession).
  resume_session           TEXT,
  -- JSON: boot id bound to process_incarnation when local; null when remote, non-minted, or unknown.
  process_boot_id          TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_worker_terminal_resources_owner
  ON worker_terminal_resources(owner_dispatch_id);
CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_pane
  ON worker_terminal_resources(pane_key);
CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_identity
  ON worker_terminal_resources(process_incarnation, host_scope);
CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_release
  ON worker_terminal_resources(release_state);

-- Read and written only by builds that sent chats a count notice per mailbox; kept for them.
CREATE TABLE IF NOT EXISTS structured_pointer_operations (
  mailbox_handle    TEXT PRIMARY KEY,
  session_id        TEXT NOT NULL,
  operation_id      TEXT NOT NULL,
  batch_fingerprint  TEXT NOT NULL,
  minted_at_ms      INTEGER NOT NULL
);

-- One row per orchestration message a chat session holds but has not yet been handed. Persisted
-- because the operation id is the send's idempotency key and the only way to find its queued card.
CREATE TABLE IF NOT EXISTS structured_mail_sends (
  mailbox_handle TEXT NOT NULL,
  message_id     TEXT NOT NULL,
  session_id     TEXT NOT NULL,
  operation_id   TEXT NOT NULL,
  minted_at_ms   INTEGER NOT NULL,
  PRIMARY KEY (mailbox_handle, message_id)
);
CREATE INDEX IF NOT EXISTS idx_structured_mail_sends_session ON structured_mail_sends(session_id);
CREATE INDEX IF NOT EXISTS idx_structured_mail_sends_message ON structured_mail_sends(message_id);

CREATE TABLE IF NOT EXISTS worker_terminal_archives (
  dispatch_id   TEXT PRIMARY KEY,
  resource_id   TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK(kind IN ('transcript_pin', 'terminal_tail', 'structured_journal')),
  content       TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- When maintenance last pruned settled history (epoch ms), so a restart waits out the interval.
CREATE TABLE IF NOT EXISTS orchestration_maintenance (
  id        INTEGER PRIMARY KEY CHECK(id = 1),
  pruned_at INTEGER
);

  `
}
