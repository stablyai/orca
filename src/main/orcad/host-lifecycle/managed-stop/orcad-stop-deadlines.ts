// Keep imports dependency-free for short-lived stop-completion commands.
export const ORCAD_SHUTDOWN_DEADLINE_MS = 15_000
export const ORCAD_DAEMON_RETIREMENT_TIMEOUT_MS = 5_000
export const ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS = 2 * ORCAD_DAEMON_RETIREMENT_TIMEOUT_MS

export const ORCAD_STOP_COMPLETION_POLL_MS = 250
// Retirement precedes the shutdown deadline; budget for both plus polling slack.
export const ORCAD_STOP_COMPLETION_BUDGET_MS =
  ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS + ORCAD_SHUTDOWN_DEADLINE_MS + 5_000
export const ORCAD_STOP_COMPLETION_POLL_ATTEMPTS = Math.ceil(
  ORCAD_STOP_COMPLETION_BUDGET_MS / ORCAD_STOP_COMPLETION_POLL_MS
)
