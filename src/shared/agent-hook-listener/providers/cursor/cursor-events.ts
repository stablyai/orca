import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import {
  agentVerdictFields,
  type AgentVerdictFields
} from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import { failedMainAgentStatus } from '../../../agent-status/lifecycle/main-agent-status'
import type { HookListenerState } from '../../listener-state'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'
import type { AgentHookSource } from '../../transport/agent-hook-relay'

const CURSOR_COMPAT_ACTIVE_EVENTS = new Set<unknown>([
  'beforeSubmitPrompt',
  'preToolUse',
  'postToolUse',
  'postToolUseFailure',
  'beforeShellExecution',
  'beforeMCPExecution',
  'afterAgentResponse',
  'stop',
  'sessionEnd'
])

/** Routes Cursor-named events carrying `cursor_version` delivered on `/hook/claude` to Cursor semantics. */
export function resolveCursorCompatHookSource(
  source: AgentHookSource,
  eventName: unknown,
  hookPayload: Record<string, unknown>
): AgentHookSource | null {
  if (source !== 'claude') {
    return source
  }
  if (typeof hookPayload.cursor_version !== 'string' || hookPayload.cursor_version.trim() === '') {
    return 'claude'
  }
  if (eventName === 'sessionStart') {
    return null
  }
  return CURSOR_COMPAT_ACTIVE_EVENTS.has(eventName) ? 'cursor' : 'claude'
}

export function normalizeCursorEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  // Why: Cursor can emit final response text after `stop`; enrich the completed row, don't resurrect the agent as working.
  const previousStatus = state.lastStatusByPaneKey.get(paneKey)?.payload
  const previousCursorDone =
    previousStatus?.state === 'done' && previousStatus.agentType === 'cursor'
      ? previousStatus
      : undefined
  const stateName =
    eventName === 'beforeSubmitPrompt' ||
    eventName === 'sessionStart' ||
    eventName === 'preToolUse' ||
    eventName === 'postToolUse' ||
    eventName === 'postToolUseFailure' ||
    // Why: these fire on every shell/MCP invocation (pre-execution gates, not just approval); treat as working to avoid waiting-notification spam.
    eventName === 'beforeShellExecution' ||
    eventName === 'beforeMCPExecution'
      ? 'working'
      : eventName === 'afterAgentResponse'
        ? previousCursorDone
          ? 'done'
          : 'working'
        : eventName === 'stop' || eventName === 'sessionEnd'
          ? 'done'
          : null

  if (!stateName) {
    return null
  }

  const snapshot = resolveToolState(
    state,
    paneKey,
    extractToolFields('cursor', eventName, hookPayload),
    { resetOnNewTurn: isNewTurnEvent('cursor', eventName) }
  )

  // Why: Cursor's stop status is 'completed', 'aborted' or 'error'; any other non-completed status counts as a cancel.
  const stopStatus = eventName === 'stop' ? hookPayload.status : undefined
  // Why: a late afterAgentResponse after stop must not clear that stop's verdict.
  const inheritedVerdict: AgentVerdictFields =
    eventName !== 'stop' && stateName === 'done' && previousCursorDone
      ? agentVerdictFields(previousCursorDone)
      : {}

  return normalizeAgentStatusPayload({
    state: stateName,
    prompt: resolvePrompt(state, paneKey, promptText, {
      resetOnNewTurn: isNewTurnEvent('cursor', eventName)
    }),
    agentType: 'cursor',
    toolName: snapshot.toolName,
    toolInput: snapshot.toolInput,
    interactivePrompt: snapshot.interactivePrompt,
    lastAssistantMessage: snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: snapshot.lastAssistantMessageIsToolOutput,
    interrupted:
      typeof stopStatus === 'string' && stopStatus !== 'completed' && stopStatus !== 'error'
        ? true
        : inheritedVerdict.interrupted,
    mainAgent: stopStatus === 'error' ? failedMainAgentStatus() : inheritedVerdict.mainAgent
  })
}
