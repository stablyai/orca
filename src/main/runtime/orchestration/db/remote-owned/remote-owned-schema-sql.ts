// What this Orca placed on paired servers that own the workers. New tables only, so an older build
// opens the file and ignores them. Facts in them change only from the server's queue, in its order.
export const REMOTE_OWNED_SCHEMA_SQL = `
-- One per (Run, server) while open; an A reset turns it into a cancel owed and the Run's next start
-- there opens a new one, under a new conversation and so a new peer Run on the server.
CREATE TABLE IF NOT EXISTS remote_run_links (
  conversation_id          TEXT PRIMARY KEY,
  run_id                   TEXT NOT NULL,
  environment_id           TEXT NOT NULL,
  peer_fingerprint         TEXT NOT NULL,
  home_fingerprint         TEXT NOT NULL,
  pairing_revision         INTEGER,
  peer_run_id              TEXT,
  -- The server's name when the link was made, for a server removed from this Orca since.
  server_name              TEXT,
  state                    TEXT NOT NULL DEFAULT 'open'
    CHECK(state IN ('open', 'cancel_owed', 'closed')),
  cancel_key               TEXT,
  cancel_attempt           INTEGER NOT NULL DEFAULT 0,
  cancel_retries           INTEGER NOT NULL DEFAULT 0,
  cancel_retry_at          INTEGER,
  last_imported_sequence   INTEGER NOT NULL DEFAULT 0,
  last_error               TEXT,
  created_at               TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_remote_run_links_open
  ON remote_run_links(run_id, environment_id) WHERE state = 'open';
CREATE INDEX IF NOT EXISTS idx_remote_run_links_environment
  ON remote_run_links(environment_id, state);

-- A Task being started on, or started on, a server. 'reserved' fences it from every other start
-- until the server answers; the answer's Dispatch is the Task's current attempt there.
CREATE TABLE IF NOT EXISTS remote_placements (
  task_id            TEXT PRIMARY KEY,
  run_id             TEXT NOT NULL,
  environment_id     TEXT NOT NULL,
  conversation_id    TEXT NOT NULL,
  state              TEXT NOT NULL CHECK(state IN ('reserved', 'accepted')),
  request_key        TEXT NOT NULL,
  prior_task_status  TEXT NOT NULL,
  dispatch_id        TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  -- Set when every send under request_key failed before leaving this Orca, so a cancel may retire
  -- the reservation; a resend clears it first.
  never_sent_at      TEXT,
  -- Monotonic per-reservation send generation so an older unsent failure cannot mark never_sent_at after a concurrent retry started.
  send_attempt       INTEGER NOT NULL DEFAULT 1,
  -- Who placed it, as a local Dispatch records its creator; each Dispatch adopted for it takes these.
  creator_orca_session_id TEXT,
  creator_pane_key   TEXT,
  creator_handle     TEXT,
  -- 'connector' when a connector conversation woke the turn that placed it.
  creator_turn_source TEXT,
  -- 1 after a same-key resend once the server had answered: its next answer proves no asker.
  asker_unproven     INTEGER NOT NULL DEFAULT 0,
  -- Stable Bot id (Bot.id) when started for a Bot, for cross-chat/cross-Run concurrency limits.
  bot_id             TEXT
);
-- Closing a link visits only its own rows here and in remote_dispatches.
CREATE INDEX IF NOT EXISTS idx_remote_placements_conversation ON remote_placements(conversation_id);

-- What the server last said about one of its Dispatches here, and any stop this Orca owes it.
CREATE TABLE IF NOT EXISTS remote_dispatches (
  dispatch_id        TEXT PRIMARY KEY,
  conversation_id    TEXT NOT NULL,
  run_id             TEXT NOT NULL,
  environment_id     TEXT NOT NULL,
  task_id            TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'pending',
  worker_state       TEXT,
  last_failure       TEXT,
  agent              TEXT,
  last_report        TEXT,
  stop_owed          INTEGER NOT NULL DEFAULT 0,
  stop_count         INTEGER NOT NULL DEFAULT 0,
  stop_attempt       INTEGER NOT NULL DEFAULT 0,
  stop_retries       INTEGER NOT NULL DEFAULT 0,
  stop_retry_at      INTEGER,
  stop_last_error    TEXT,
  -- This Orca already ran the Task half for the attempt: 1 for a stop the server did not answer,
  -- 2 once it was abandoned here. The first result stands: later states from the server change
  -- only this record. Abandoned here, the attempt is settled for a retry, as a local abandon is.
  task_settled_here  INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  -- When this Orca recorded the server's start answer or, after that, its latest state for the
  -- Dispatch. Reports and this Orca's own stop bookkeeping leave it.
  updated_at         TEXT NOT NULL DEFAULT (datetime('now')),
  -- Its placement's creator, so it lists under the chat or pane that started it as a local one does.
  creator_orca_session_id TEXT,
  creator_pane_key   TEXT,
  creator_handle     TEXT,
  creator_turn_source TEXT,
  -- 1 when this Orca's own receipt of the start named that creator as its asker; a creator copied
  -- by adoption alone is 0, so only the start's answer lets its outcome report where it was asked.
  asker_proven       INTEGER NOT NULL DEFAULT 0,
  -- The server's workspace the start created, when its answer named one.
  worktree_id        TEXT,
  -- Stable Bot id (Bot.id) copied from its placement or earlier Dispatch.
  bot_id             TEXT,
  -- 1 while the server still holds a user-kept/user-requested terminal for this Dispatch.
  terminal_retained  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_remote_dispatches_run ON remote_dispatches(run_id);
CREATE INDEX IF NOT EXISTS idx_remote_dispatches_task ON remote_dispatches(task_id);
CREATE INDEX IF NOT EXISTS idx_remote_dispatches_conversation ON remote_dispatches(conversation_id);
CREATE INDEX IF NOT EXISTS idx_remote_dispatches_stop_owed
  ON remote_dispatches(environment_id) WHERE stop_owed = 1;

-- Each distinct stop intent from this Orca and the count it was given, so a retry of an older
-- intent finds its own count instead of minting another.
CREATE TABLE IF NOT EXISTS remote_stop_intents (
  dispatch_id  TEXT NOT NULL,
  intent_key   TEXT NOT NULL,
  stop_count   INTEGER NOT NULL,
  PRIMARY KEY (dispatch_id, intent_key)
);

-- A question a remote worker asked here; its reply goes to the server that owns the question.
CREATE TABLE IF NOT EXISTS remote_owned_questions (
  message_id       TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL,
  run_id           TEXT NOT NULL,
  environment_id   TEXT NOT NULL,
  dispatch_id      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_remote_owned_questions_run ON remote_owned_questions(run_id);

-- Durable slot hold for a remote follow-up (orchestration.send to a settled remote Dispatch).
-- Survives timeouts and restarts until the server confirms outcome or the link closes.
CREATE TABLE IF NOT EXISTS remote_follow_up_holds (
  hold_id              TEXT PRIMARY KEY,
  conversation_id      TEXT NOT NULL,
  run_id               TEXT NOT NULL,
  environment_id       TEXT NOT NULL,
  target_dispatch_id   TEXT NOT NULL,
  bot_id               TEXT NOT NULL,
  request_key          TEXT,
  state                TEXT NOT NULL CHECK(state IN ('reserved', 'confirmed')),
  resolved_dispatch_id TEXT,
  attempt_generation   INTEGER NOT NULL DEFAULT 0,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_remote_follow_up_holds_request
  ON remote_follow_up_holds(conversation_id, request_key)
  WHERE request_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_remote_follow_up_holds_bot_reserved
  ON remote_follow_up_holds(bot_id)
  WHERE state = 'reserved';
CREATE INDEX IF NOT EXISTS idx_remote_follow_up_holds_conversation
  ON remote_follow_up_holds(conversation_id);
CREATE INDEX IF NOT EXISTS idx_remote_follow_up_holds_target
  ON remote_follow_up_holds(conversation_id, target_dispatch_id)
  WHERE state = 'reserved';

CREATE TABLE IF NOT EXISTS remote_bot_allowance_revisions (
  bot_id        TEXT PRIMARY KEY,
  last_revision INTEGER NOT NULL
);
`
