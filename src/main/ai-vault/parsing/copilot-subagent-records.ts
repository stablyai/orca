import { extractString } from '../../../shared/text/trimmed-string'

/** Subagent records belong to child agent runs, not the main Copilot conversation thread. */
export function isCopilotSubagentRecord(
  record: Record<string, unknown>,
  data: Record<string, unknown>
): boolean {
  return extractString(record.agentId) !== null || extractString(data.parentToolCallId) !== null
}

/** A `user.message` whose `source` is `agent-*` is a prompt one agent sent to another. */
export function isCopilotAgentPrompt(source: string | null): boolean {
  return source?.startsWith('agent-') === true
}
