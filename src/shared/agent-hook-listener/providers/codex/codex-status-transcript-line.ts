// Codex writes these lifecycle types as JSON strings; message and non-limit token records need no decoding.
// Why: a bare SubAgentActivity alternative doubles the scan cost on real rollouts; its type key keeps it flat.
const STATUS_RECORD_TYPE =
  /"(?:turn_context|thread_settings_applied|sub_agent_activity|task_started|turn_started|task_complete|turn_complete|turn_aborted|type":"SubAgentActivity)"/
// Goal records mark a turn that changed its own goal (codex-turn-transcript trackCodexGoalTurn).
const PARENT_STATUS_RECORD_TYPE =
  /"(?:(?:turn_context|thread_settings_applied|sub_agent_activity|task_started|turn_started|task_complete|turn_complete|turn_aborted|thread_goal_updated|user\.goal|name":"update_goal|type":"SubAgentActivity)"|rate_limits"\s*:\s*\{)/

export function isCodexStatusTranscriptLine(line: string): boolean {
  return STATUS_RECORD_TYPE.test(line)
}

/** Parent rollouts also keep non-null TokenCount.rate_limits in one scan for usage-limit reset times. */
export function isCodexParentStatusTranscriptLine(line: string): boolean {
  return PARENT_STATUS_RECORD_TYPE.test(line)
}
