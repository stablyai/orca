import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import { failedMainAgentStatus } from '../../../agent-status/lifecycle/main-agent-status'
import type { HookListenerState } from '../../listener-state'
import {
  resolvePrompt,
  resolveToolState,
  shouldIgnoreCompactContinuationUserPromptSubmit
} from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'
import { readString } from '../../tool-input-preview'

// Auto-allowed AskUserQuestion still blocks a human on PreToolUse.
function isKimiUserInputTool(toolName: string | undefined): boolean {
  return toolName?.replaceAll(/[^a-z0-9]/gi, '').toLowerCase() === 'askuserquestion'
}

/** Kimi's `agent_id` is `main` for the lead; the journal path, sent only on Stop, covers builds without it. */
function isKimiSubagentTurnEnd(hookPayload: Record<string, unknown>): boolean {
  const agentId =
    readString(hookPayload, 'agent_id') ??
    /[\\/]agents[\\/]([^\\/]+)[\\/][^\\/]+$/.exec(
      readString(hookPayload, 'transcript_path') ?? ''
    )?.[1]
  return agentId !== undefined && agentId !== 'main'
}

// Normalize Claude-shaped events while retaining Kimi attribution.
export function normalizeKimiEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  if (shouldIgnoreCompactContinuationUserPromptSubmit(eventName, promptText)) {
    return null
  }
  if (eventName === 'SessionStart') {
    // Why: a resumed session's only pre-prompt signal, so its id stays resumable at the next quit
    // (#31311); `startup` fires mid-submit of the first message, so it is not an idle boundary.
    return hookPayload['source'] === 'resume'
      ? normalizeAgentStatusPayload({
          state: 'done',
          prompt: '',
          agentType: 'kimi',
          sessionBoundary: true
        })
      : null
  }

  if (
    (eventName === 'Stop' || eventName === 'StopFailure' || eventName === 'Interrupt') &&
    isKimiSubagentTurnEnd(hookPayload)
  ) {
    return null
  }

  const toolName = readString(hookPayload, 'tool_name')
  const isUserInputTool = isKimiUserInputTool(toolName)

  let stateName: 'working' | 'waiting' | 'done' | null = null
  if (
    eventName === 'UserPromptSubmit' ||
    eventName === 'PostToolUse' ||
    eventName === 'PostToolUseFailure' ||
    (eventName === 'PreToolUse' && !isUserInputTool)
  ) {
    stateName = 'working'
  } else if (eventName === 'PermissionRequest' || (eventName === 'PreToolUse' && isUserInputTool)) {
    stateName = 'waiting'
  } else if (eventName === 'Stop' || eventName === 'StopFailure' || eventName === 'Interrupt') {
    stateName = 'done'
  }

  if (!stateName) {
    return null
  }

  const snapshot = resolveToolState(
    state,
    paneKey,
    extractToolFields('kimi', eventName, {
      ...hookPayload,
      last_assistant_message: hookPayload.last_assistant_message ?? hookPayload.response_text
    }),
    { resetOnNewTurn: isNewTurnEvent('kimi', eventName) }
  )

  return normalizeAgentStatusPayload({
    state: stateName,
    prompt: resolvePrompt(state, paneKey, promptText, {
      resetOnNewTurn: isNewTurnEvent('kimi', eventName)
    }),
    agentType: 'kimi',
    toolName: snapshot.toolName,
    toolInput: snapshot.toolInput,
    interactivePrompt: snapshot.interactivePrompt,
    lastAssistantMessage: snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: snapshot.lastAssistantMessageIsToolOutput,
    // Why: Kimi ends a cancelled turn with Interrupt and never sends Stop for it.
    interrupted: eventName === 'Interrupt' ? true : undefined,
    mainAgent: eventName === 'StopFailure' ? failedMainAgentStatus() : undefined
  })
}
