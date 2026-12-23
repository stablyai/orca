const RELEASED_SQL = `(ownership_state = 'released' OR release_state = 'released')`

/** Picks a reused handle's or process's current row: unreleased, then newest update, then newest row. */
export const CURRENT_WORKER_TERMINAL_RESOURCE_ORDER_SQL = `ORDER BY ${RELEASED_SQL}, updated_at DESC, rowid DESC LIMIT 1`

/** Read backwards these give that exact order (rowid ends every index), so a lookup reads one row. */
export const CURRENT_WORKER_TERMINAL_RESOURCE_INDEXES_SQL = `
    CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_handle_current
      ON worker_terminal_resources(terminal_handle, ${RELEASED_SQL} DESC, updated_at);
    CREATE INDEX IF NOT EXISTS idx_worker_terminal_resources_incarnation_current
      ON worker_terminal_resources(process_incarnation, ${RELEASED_SQL} DESC, updated_at)
      WHERE process_incarnation IS NOT NULL`
