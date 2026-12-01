/** Sent by hook scripts that print Orca's answer as a Claude Code hook decision. */
export const AGENT_TOOL_DECISION_HEADER = 'x-orca-hook-decision'
export const CLAUDE_PRE_TOOL_USE_DECISION = 'claude-pre-tool-use-v1'
export const CLAUDE_PERMISSION_REQUEST_DECISION = 'claude-permission-request-v1'
// Why 122 s: past Claude's 2:00 auto-block, inside the script's 126 s curl and the entry's 130 s timeout.
export const CLAUDE_PERMISSION_HOLD_BUDGET_MS = 122_000
