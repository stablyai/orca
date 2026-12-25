import type { ParsedAgentStatusPayload } from '../../../../agent-status/contracts/agent-status-types'
import type { HookListenerState } from '../../../listener-state'
import { readClaudeBackgroundAgentTasks } from '../background-tasks/claude-background-task-inventory'
import { trackClaudeTaskNotificationDelivery } from '../background-tasks/claude-task-notification-delivery'
import { buildClaudeCachedLeadStatusPayload } from './claude-lifecycle-events'
import { CLAUDE_LATE_TOOL_RESULT_EVENT, isCurrentClaudeTurn } from './claude-prompt-turn-order'
import { recordClaudeTeammateSpawn } from './claude-teammate-spawn'

/** Records the background work an ended turn's PostToolUse launched, which can still hold the pane. */
export function settleLateClaudeToolResult(
  state: HookListenerState,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  trackClaudeTaskNotificationDelivery(
    state,
    paneKey,
    'PostToolUse',
    hookPayload,
    readClaudeBackgroundAgentTasks(hookPayload)
  )
  recordClaudeTeammateSpawn(state, paneKey, hookPayload)
  // Restating a wait would replace the prompt row a receiver holds.
  return isCurrentClaudeTurn(state, paneKey, hookPayload) &&
    state.claudeLeadStateByPaneKey.get(paneKey)?.state !== 'waiting'
    ? buildClaudeCachedLeadStatusPayload(state, CLAUDE_LATE_TOOL_RESULT_EVENT, paneKey, hookPayload)
    : null
}
