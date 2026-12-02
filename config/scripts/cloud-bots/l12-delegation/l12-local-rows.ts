// The local rows the L12 evidence keeps, read the same way from the live host's orchestration database
// (sqlite3, read-only) and from the in-memory harness. Columns are named, so a request body or a mail
// body never leaves the host unredacted.
export const L12_LOCAL_ROW_SQL = {
  delegation: `SELECT dispatch_id, attempt_id, run_id, task_id, consumer_generation, account, state,
      attempt_state, last_attempt, consume_owed, consumed_at, cancel_owed, retries, last_error,
      created_at, updated_at
    FROM cloud_delegations WHERE dispatch_id = ?`,
  dispatch: `SELECT dispatch_id, run_id, task_id, environment_id, status, worker_state, last_failure,
      stop_owed, task_settled_here, created_at, updated_at
    FROM remote_dispatches WHERE dispatch_id = ?`,
  task: `SELECT id, status FROM tasks WHERE id = ?`,
  workerDoneMails: `SELECT COUNT(*) AS n FROM messages WHERE type = 'worker_done' AND from_handle = ?`,
  delegationCount: `SELECT COUNT(*) AS n FROM cloud_delegations`
} as const
