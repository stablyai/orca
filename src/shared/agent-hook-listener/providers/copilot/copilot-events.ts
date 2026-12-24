import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import { readFirstString } from '../../interactive-tool'
import { failedMainAgentStatus } from '../../../agent-status/lifecycle/main-agent-status'
import type { HookListenerState } from '../../listener-state'
import { previousDoneVerdict } from '../../main-agent-turn-state'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'
import {
  isAskUserTool,
  normalizeCopilotEventName,
  resolveCopilotEventName
} from './copilot-tool-fields'

/** A subagent's prompt and Stop are not the pane's while the lead's own turn, which awaits it, is open. */
function isCopilotSubagentTurnEvent(
  state: HookListenerState,
  eventName: unknown,
  paneKey: string,
  hookPayload: Record<string, unknown>
): boolean {
  if (readFirstString(hookPayload, ['parentAgentId', 'parent_agent_id'])) {
    return (
      (eventName === 'UserPromptSubmit' || eventName === 'Stop') &&
      state.copilotOpenLeadTurnByPaneKey.has(paneKey)
    )
  }
  if (
    eventName === 'UserPromptSubmit' ||
    eventName === 'PreToolUse' ||
    eventName === 'PostToolUse'
  ) {
    state.copilotOpenLeadTurnByPaneKey.set(paneKey, true)
  } else if (eventName === 'Stop' || eventName === 'SessionEnd' || eventName === 'ErrorOccurred') {
    // A failed API call can end the turn with no Stop; a retry that works reopens it at its next tool.
    state.copilotOpenLeadTurnByPaneKey.delete(paneKey)
  }
  return false
}

// Why: Copilot PermissionRequest fires before allow/ask/deny (stays working); ask_user and notification prompts are the real blocked signals.
export function normalizeCopilotEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  const normalizedEventName = normalizeCopilotEventName(
    resolveCopilotEventName(eventName, hookPayload)
  )
  if (isCopilotSubagentTurnEvent(state, normalizedEventName, paneKey, hookPayload)) {
    return null
  }
  const notificationType = readFirstString(hookPayload, ['notification_type', 'notificationType'])
  const isBlockingNotification =
    normalizedEventName === 'Notification' &&
    (notificationType === 'permission_prompt' || notificationType === 'elicitation_dialog')
  const toolSnapshot = extractToolFields('copilot', normalizedEventName, hookPayload)
  const isAskUserPrompt =
    (normalizedEventName === 'PreToolUse' || normalizedEventName === 'PermissionRequest') &&
    isAskUserTool(toolSnapshot.toolName)
  const stateName =
    normalizedEventName === 'SessionStart' ||
    normalizedEventName === 'UserPromptSubmit' ||
    normalizedEventName === 'PostToolUse' ||
    normalizedEventName === 'PostToolUseFailure'
      ? 'working'
      : isBlockingNotification || isAskUserPrompt
        ? 'blocked'
        : normalizedEventName === 'PreToolUse' || normalizedEventName === 'PermissionRequest'
          ? 'working'
          : normalizedEventName === 'Stop' || normalizedEventName === 'SessionEnd'
            ? 'done'
            : normalizedEventName === 'ErrorOccurred'
              ? hookPayload.recoverable === true
                ? 'working'
                : 'done'
              : null

  if (!stateName) {
    return null
  }

  const snapshot = resolveToolState(state, paneKey, toolSnapshot, {
    resetOnNewTurn: isNewTurnEvent('copilot', normalizedEventName)
  })

  const effectivePrompt = normalizedEventName === 'Notification' ? '' : promptText
  // Why: SessionEnd after a non-recoverable ErrorOccurred or cancellation must keep both verdict forms.
  const inheritedVerdict =
    normalizedEventName === 'SessionEnd' ? previousDoneVerdict(state, paneKey, 'copilot') : {}

  return normalizeAgentStatusPayload({
    state: stateName,
    prompt: resolvePrompt(state, paneKey, effectivePrompt, {
      resetOnNewTurn: isNewTurnEvent('copilot', normalizedEventName)
    }),
    agentType: 'copilot',
    toolName: snapshot.toolName,
    toolInput: snapshot.toolInput,
    interactivePrompt: snapshot.interactivePrompt,
    lastAssistantMessage: snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: snapshot.lastAssistantMessageIsToolOutput,
    interrupted: inheritedVerdict.interrupted,
    mainAgent:
      normalizedEventName === 'ErrorOccurred' && stateName === 'done'
        ? failedMainAgentStatus()
        : inheritedVerdict.mainAgent
  })
}
