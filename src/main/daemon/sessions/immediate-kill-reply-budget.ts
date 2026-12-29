// Import-free so runtime modules, and tests that mock the kill machinery, can read the budget.

// Leave room for capture and root exit within daemon-entry's 5s shutdown budget.
export const SHUTDOWN_DESCENDANT_VERIFY_MS = 2_500
export const SHUTDOWN_DESCENDANT_TABLE_TIMEOUT_MS = 250
export const IMMEDIATE_KILL_PHYSICAL_EXIT_TIMEOUT_MS = 8_000
export const SESSION_FORCE_KILL_RETRY_MS = 250
// A root shell left alone after the descendant sweep only has to run its exit traps and save history.
export const ROOT_SHELL_HANGUP_GRACE_MS = 1_000
// Mirrors PROCESS_TABLE_TIMEOUT_MS, which bounds the ps read of the hang-up's PTY group sweep.
export const ROOT_SHELL_HANGUP_TABLE_TIMEOUT_MS = 1_000
// Mirrors DESCENDANT_SNAPSHOT_TIMEOUT_MS, which immediate teardown's initial capture and shared-daemon command read each use.
export const IMMEDIATE_KILL_CAPTURE_TIMEOUT_MS = 1_000

/** Include descendant capture, the shared-daemon and login-shell command reads, two overrunning table reads, the root
 * shell's hangup group sweep and grace, a force-kill retry and physical-exit verification. */
export const IMMEDIATE_KILL_REPLY_BUDGET_MS =
  2 * IMMEDIATE_KILL_CAPTURE_TIMEOUT_MS +
  SHUTDOWN_DESCENDANT_VERIFY_MS +
  3 * SHUTDOWN_DESCENDANT_TABLE_TIMEOUT_MS +
  ROOT_SHELL_HANGUP_TABLE_TIMEOUT_MS +
  ROOT_SHELL_HANGUP_GRACE_MS +
  SESSION_FORCE_KILL_RETRY_MS +
  IMMEDIATE_KILL_PHYSICAL_EXIT_TIMEOUT_MS
