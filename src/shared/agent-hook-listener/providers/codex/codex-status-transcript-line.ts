// Codex writes these lifecycle types as JSON strings; message and non-limit token records need no decoding.
// Why: a bare SubAgentActivity alternative doubles the scan cost on real rollouts; its type key keeps it flat.
const STATUS_RECORD_TYPE =
  /"(?:turn_context|thread_settings_applied|sub_agent_activity|task_started|turn_started|task_complete|turn_complete|turn_aborted|type":"SubAgentActivity)"/
const RATE_LIMITS_OBJECT = /"rate_limits"\s*:\s*\{/

export function isCodexStatusTranscriptLine(line: string): boolean {
  return STATUS_RECORD_TYPE.test(line) || RATE_LIMITS_OBJECT.test(line)
}
