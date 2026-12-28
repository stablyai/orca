/** Installed after migrations: it reads columns an older remote_placements gains there. */
export const REMOTE_PLACEMENT_ATTEMPTS_SQL = `
  CREATE TABLE IF NOT EXISTS remote_placement_send_attempts (
    task_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    request_key TEXT NOT NULL,
    send_attempt INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('prepared', 'sent', 'refused')),
    refused_at INTEGER,
    PRIMARY KEY(task_id, conversation_id, request_key, send_attempt)
  );
  CREATE INDEX IF NOT EXISTS idx_remote_placement_send_state
    ON remote_placement_send_attempts(task_id, conversation_id, request_key, state);
  -- A placement an older Orca resent may have earlier sends it never recorded: attempt 0 stands for them.
  INSERT OR IGNORE INTO remote_placement_send_attempts(task_id, conversation_id, request_key, send_attempt, state)
    SELECT p.task_id, p.conversation_id, p.request_key, 0, 'sent' FROM remote_placements p
    WHERE p.send_attempt > 1 AND p.never_sent_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM remote_placement_send_attempts known
        WHERE known.task_id = p.task_id AND known.conversation_id = p.conversation_id
          AND known.request_key = p.request_key);
  INSERT OR IGNORE INTO remote_placement_send_attempts(task_id, conversation_id, request_key, send_attempt, state)
    SELECT task_id, conversation_id, request_key, send_attempt,
      CASE WHEN never_sent_at IS NULL THEN 'sent' ELSE 'refused' END
    FROM remote_placements;
  -- TEMP: an older Orca opening this file records no sends, so the backfill above must find none for them.
  CREATE TEMP TRIGGER IF NOT EXISTS trg_remote_placement_first_send AFTER INSERT ON main.remote_placements
  BEGIN
    INSERT OR IGNORE INTO remote_placement_send_attempts(task_id, conversation_id, request_key, send_attempt, state)
      VALUES (NEW.task_id, NEW.conversation_id, NEW.request_key, NEW.send_attempt, 'prepared');
  END;
  CREATE TEMP TRIGGER IF NOT EXISTS trg_remote_placement_next_send
    AFTER UPDATE OF conversation_id, request_key, send_attempt ON main.remote_placements
  BEGIN
    INSERT OR IGNORE INTO remote_placement_send_attempts(task_id, conversation_id, request_key, send_attempt, state)
      VALUES (NEW.task_id, NEW.conversation_id, NEW.request_key, NEW.send_attempt, 'prepared');
  END;
  -- Every send of the request is now proven unsent, including one claimed at a socket that then failed.
  CREATE TEMP TRIGGER IF NOT EXISTS trg_remote_placement_never_sent
    AFTER UPDATE OF never_sent_at ON main.remote_placements WHEN NEW.never_sent_at IS NOT NULL
  BEGIN
    UPDATE remote_placement_send_attempts SET state = 'refused',
        refused_at = COALESCE(refused_at, CAST(unixepoch('subsec') * 1000 AS INTEGER))
      WHERE task_id = NEW.task_id AND conversation_id = NEW.conversation_id
        AND request_key = NEW.request_key;
  END;

  -- A Task's next start reuses its placement row; the worker it replaces may still be running.
  CREATE TABLE IF NOT EXISTS bot_budget_replaced_remote_attempts (
    task_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    request_key TEXT NOT NULL,
    dispatch_id TEXT NOT NULL,
    send_attempt INTEGER NOT NULL,
    PRIMARY KEY(task_id, conversation_id, request_key)
  );
  CREATE TEMP TRIGGER IF NOT EXISTS trg_remote_placement_replaced_attempt
    AFTER UPDATE OF conversation_id, request_key ON main.remote_placements
    WHEN OLD.dispatch_id IS NOT NULL
      AND (OLD.conversation_id <> NEW.conversation_id OR OLD.request_key <> NEW.request_key)
  BEGIN
    INSERT INTO bot_budget_replaced_remote_attempts(task_id, conversation_id, request_key, dispatch_id, send_attempt)
      VALUES (OLD.task_id, OLD.conversation_id, OLD.request_key, OLD.dispatch_id, OLD.send_attempt)
      ON CONFLICT DO UPDATE SET send_attempt = MAX(send_attempt, excluded.send_attempt)
      WHERE dispatch_id = excluded.dispatch_id;
  END;

  CREATE INDEX IF NOT EXISTS idx_worker_terminal_budget_active
    ON worker_terminal_resources(owner_dispatch_id) WHERE release_state <> 'released';
  CREATE INDEX IF NOT EXISTS idx_remote_placement_budget_reserved
    ON remote_placements(task_id) WHERE state = 'reserved' AND never_sent_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_remote_placement_budget_unknown
    ON remote_placements(task_id) WHERE state = 'accepted' AND dispatch_id IS NULL AND never_sent_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_remote_placement_budget_dispatch
    ON remote_placements(dispatch_id) WHERE state = 'accepted' AND never_sent_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_remote_dispatch_budget_unproven
    ON remote_dispatches(dispatch_id) WHERE worker_state IS NULL OR worker_state <> 'stopped';
`
