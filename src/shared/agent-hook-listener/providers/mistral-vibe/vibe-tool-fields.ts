import { extractClaudeToolFields } from '../claude/claude-tool-fields'
import type { ToolSnapshot } from '../../listener-event'

/** Vibe's events under the Claude names whose fields they carry, or null when none applies. */
function claudeEventFor(eventName: unknown, hookPayload: Record<string, unknown>): string | null {
  switch (eventName) {
    case 'pre_tool':
      return 'PreToolUse'
    case 'post_tool':
      return hookPayload.tool_status === 'failure' ? 'PostToolUseFailure' : 'PostToolUse'
    case 'post_agent':
      return 'Stop'
    case 'notification':
      return hookPayload.notification_type === 'approval_requested'
        ? 'PermissionRequest'
        : hookPayload.notification_type === 'turn_failed'
          ? 'StopFailure'
          : null
    default:
      return null
  }
}

/**
 * Vibe's tool and reply fields, read as Claude's are: `tool_output_text` is the tool's output or
 * its error, `response_text` the turn's reply, and a failed turn's `message` its error.
 */
export function extractVibeToolFields(
  eventName: unknown,
  hookPayload: Record<string, unknown>
): ToolSnapshot {
  const claudeEvent = claudeEventFor(eventName, hookPayload)
  if (!claudeEvent) {
    return {}
  }
  return extractClaudeToolFields(claudeEvent, {
    ...hookPayload,
    // Vibe's transcript_path is the session's folder, not a transcript file to read a reply from.
    transcript_path: undefined,
    tool_response: hookPayload.tool_output_text,
    last_assistant_message:
      eventName === 'post_agent' ? hookPayload.response_text : hookPayload.message
  })
}
