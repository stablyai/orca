/** Recorded worker usage whose Dispatch row is gone, for the rest of the 30-day report window. The
 *  trigger copies it in the deleting statement, so every path that deletes a Dispatch keeps it. */
export const WORKER_USAGE_HISTORY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS worker_usage_history (
  dispatch_id  TEXT PRIMARY KEY,
  usage        TEXT NOT NULL,
  completed_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS trg_dispatch_contexts_keep_usage
  AFTER DELETE ON dispatch_contexts
  WHEN OLD.usage IS NOT NULL AND OLD.completed_at IS NOT NULL
    AND OLD.status NOT IN ('pending', 'dispatched')
BEGIN
  INSERT OR REPLACE INTO worker_usage_history (dispatch_id, usage, completed_at)
    VALUES (OLD.id, OLD.usage, OLD.completed_at);
END;
`

export const DROP_WORKER_USAGE_HISTORY_TRIGGER_SQL =
  'DROP TRIGGER IF EXISTS trg_dispatch_contexts_keep_usage;'
