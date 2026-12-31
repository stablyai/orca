import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import { failedMainAgentStatus } from '../../../agent-status/lifecycle/main-agent-status'
import type { HookListenerState } from '../../listener-state'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'
import { readString } from '../../tool-input-preview'

/**
 * Mistral Vibe's `[[hooks]]` events, as Orca installs them: `pre_agent` and `post_agent` for the
 * main agent only, every tool call, `notification` for approvals, questions and failed turns, and
 * `session_start` for a resumed session.
 */
export function normalizeVibeEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  // A subagent runs as a child session; its tool calls happen inside the main turn.
  if (readString(hookPayload, 'parent_session_id')) {
    return null
  }
  if (eventName === 'session_start') {
    // Why: a resumed session's only pre-prompt signal, so its id stays resumable at the next quit.
    return hookPayload.source === 'resume'
      ? normalizeAgentStatusPayload({
          state: 'done',
          prompt: '',
          agentType: 'mistral-vibe',
          sessionBoundary: true
        })
      : null
  }
  const notification = eventName === 'notification' ? hookPayload.notification_type : undefined
  let stateName: 'working' | 'waiting' | 'done' | null = null
  if (eventName === 'pre_agent' || eventName === 'pre_tool' || eventName === 'post_tool') {
    stateName = 'working'
  } else if (notification === 'approval_requested' || notification === 'question_asked') {
    stateName = 'waiting'
  } else if (eventName === 'post_agent' || notification === 'turn_failed') {
    // `turn_completed` restates `post_agent`, which also carries the reply.
    stateName = 'done'
  }
  if (!stateName) {
    return null
  }

  const newTurn = isNewTurnEvent('mistral-vibe', eventName)
  const snapshot = resolveToolState(
    state,
    paneKey,
    extractToolFields('mistral-vibe', eventName, hookPayload),
    { resetOnNewTurn: newTurn }
  )
  return normalizeAgentStatusPayload({
    state: stateName,
    prompt: resolvePrompt(state, paneKey, promptText, { resetOnNewTurn: newTurn }),
    agentType: 'mistral-vibe',
    toolName: snapshot.toolName,
    toolInput: snapshot.toolInput,
    interactivePrompt: snapshot.interactivePrompt,
    lastAssistantMessage: snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: snapshot.lastAssistantMessageIsToolOutput,
    mainAgent: notification === 'turn_failed' ? failedMainAgentStatus() : undefined
  })
}
