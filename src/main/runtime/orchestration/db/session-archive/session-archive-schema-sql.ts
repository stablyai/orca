// Session archives and moves. New tables only, so an older build opens the file and ignores them.
export const SESSION_ARCHIVE_SCHEMA_SQL = `
-- On the host that runs a worker: the turns archived for its Dispatch and the move generation it
-- runs under. A restarted host reads it before resuming, so a superseded copy never resumes.
CREATE TABLE IF NOT EXISTS session_archive_dispatches (
  dispatch_id      TEXT PRIMARY KEY,
  task_id          TEXT NOT NULL,
  generation       INTEGER NOT NULL DEFAULT 0,
  turn             INTEGER NOT NULL DEFAULT 0,
  -- The project selector of an attempt a move started, whose own start names none.
  repo_selector    TEXT,
  state            TEXT NOT NULL DEFAULT 'active'
    CHECK(state IN ('active', 'sealed', 'superseded')),
  last_packed_at   TEXT,
  last_error       TEXT,
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
-- On the home: one row per Task that was ever moved or resumed elsewhere. The generation rises on
-- every re-placement; a server call or report under an older one is refused.
CREATE TABLE IF NOT EXISTS task_move_generations (
  task_id              TEXT PRIMARY KEY,
  generation           INTEGER NOT NULL DEFAULT 0,
  current_dispatch_id  TEXT,
  state                TEXT NOT NULL DEFAULT 'idle'
    CHECK(state IN ('idle', 'moving', 'resuming', 'failed')),
  -- The move in flight: its liveness operation, how far it got, where it goes, and the start's
  -- request key, so a retry of a failed move continues it instead of starting a second one.
  operation_id         TEXT,
  phase                TEXT CHECK(phase IS NULL OR phase IN ('sealing', 'sealed', 'starting')),
  target               TEXT,
  request_key          TEXT,
  auto_attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at      INTEGER,
  last_error           TEXT,
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);
`
