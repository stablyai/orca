import {
  AGENT_STATUS_ASSISTANT_MESSAGE_MAX_LENGTH,
  AGENT_STATUS_INTERACTIVE_PROMPT_MAX_LENGTH,
  AGENT_STATUS_TOOL_NAME_MAX_LENGTH,
  normalizeMainAgentStatusField,
  type AgentStatusState,
  type AgentWorkingMode,
  type ParsedAgentStatusPayload
} from '../../../../agent-status/contracts/agent-status-types'
import {
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  normalizeBackgroundCommandsField,
  normalizeInteractivePromptField,
  normalizeOptionalField,
  normalizeOptionalMultilineField,
  normalizePromptField,
  normalizeTurnCompletedAtField
} from '../../../../agent-status/contracts/agent-status-field-normalization'
import {
  agentSubagentsEqual,
  normalizeAgentSubagentsField
} from '../../../../agent-status/contracts/agent-status-subagent-snapshot'
import { claudeRosterToSnapshots } from './claude-subagent-roster'
import { resolvePrompt, resolveToolState } from '../../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../../provider-event-routing'
import type { HookListenerState } from '../../../listener-state'
import { mainAgentTurnInterrupted } from '../../../../agent-status/lifecycle/agent-lead-status-fold'
import { claudeMainAgentStatusForPayload } from './claude-roster-state'

export function buildClaudeStatusPayload(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  options: {
    stateName: AgentStatusState
    workingMode?: AgentWorkingMode
    updateToolSnapshot: boolean
    /** A new prompt_id opened the turn on this event, ahead of its prompt event. */
    opensTurn?: boolean
    sessionBoundary?: boolean
    claudeTaskWakeupPending?: ParsedAgentStatusPayload['claudeTaskWakeupPending']
  }
): ParsedAgentStatusPayload | null {
  const newTurn = options.opensTurn === true || isNewTurnEvent('claude', eventName)
  // Roster refreshes read cached tool state without clearing live cards or previews.
  const snapshot = options.updateToolSnapshot
    ? resolveToolState(state, paneKey, extractToolFields('claude', eventName, hookPayload), {
        resetOnNewTurn: newTurn
      })
    : (state.lastToolByPaneKey.get(paneKey) ?? {})

  const statusState = options.stateName
  // Read mainAgent/verdict/turn stamp from one lead record; keep interruption there while child-held rows omit it.
  const mainAgentRecord = state.claudeLeadStateByPaneKey.get(paneKey)
  const previousPayload = state.lastStatusByPaneKey.get(paneKey)?.payload

  const roster = state.claudeSubagentRosterByPaneKey.get(paneKey)
  const normalizedSubagents =
    roster && roster.size > 0
      ? normalizeAgentSubagentsField(claudeRosterToSnapshots(roster))
      : undefined
  const subagents =
    normalizedSubagents &&
    previousPayload?.subagents &&
    agentSubagentsEqual(normalizedSubagents, previousPayload.subagents)
      ? previousPayload.subagents
      : normalizedSubagents

  const rawMainAgent = mainAgentRecord
    ? claudeMainAgentStatusForPayload(mainAgentRecord)
    : undefined
  const normalizedMainAgent = !rawMainAgent
    ? undefined
    : rawMainAgent.failure !== undefined
      ? normalizeMainAgentStatusField(rawMainAgent)
      : Number.isFinite(rawMainAgent.stateStartedAt)
        ? rawMainAgent
        : undefined
  const previousMainAgent = previousPayload?.mainAgent
  const mainAgent =
    normalizedMainAgent &&
    previousMainAgent &&
    normalizedMainAgent.state === previousMainAgent.state &&
    normalizedMainAgent.stateStartedAt === previousMainAgent.stateStartedAt &&
    normalizedMainAgent.outcome === previousMainAgent.outcome &&
    normalizedMainAgent.stopping === previousMainAgent.stopping &&
    normalizedMainAgent.failure === undefined &&
    previousMainAgent.failure === undefined
      ? previousMainAgent
      : normalizedMainAgent

  // Only lead events reset prompt labels; child refreshes retain them.
  const rawPrompt = resolvePrompt(state, paneKey, promptText, {
    resetOnNewTurn: options.updateToolSnapshot && newTurn
  })

  // Validate only hook-supplied fields directly; constants and already-clamped lead state need no re-pass.
  return {
    state: statusState,
    workingMode:
      statusState === 'working' && options.workingMode === 'monitoring' ? 'monitoring' : undefined,
    prompt: normalizePromptField(rawPrompt),
    agentType: 'claude',
    model: mainAgentRecord?.model,
    toolName:
      snapshot.toolName !== undefined
        ? normalizeOptionalField(snapshot.toolName, AGENT_STATUS_TOOL_NAME_MAX_LENGTH)
        : undefined,
    toolInput:
      snapshot.toolInput !== undefined
        ? normalizeOptionalField(snapshot.toolInput, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH)
        : undefined,
    interactivePrompt:
      snapshot.interactivePrompt !== undefined
        ? normalizeInteractivePromptField(
            snapshot.interactivePrompt,
            AGENT_STATUS_INTERACTIVE_PROMPT_MAX_LENGTH
          )
        : undefined,
    lastAssistantMessage:
      snapshot.lastAssistantMessage !== undefined
        ? normalizeOptionalMultilineField(
            snapshot.lastAssistantMessage,
            AGENT_STATUS_ASSISTANT_MESSAGE_MAX_LENGTH
          )
        : undefined,
    lastAssistantMessageIsToolOutput:
      snapshot.lastAssistantMessageIsToolOutput === true ? true : undefined,
    interrupted:
      mainAgentTurnInterrupted(mainAgentRecord) && statusState === 'done' ? true : undefined,
    sessionBoundary: options.sessionBoundary === true && statusState === 'done' ? true : undefined,
    turnCompletedAt: normalizeTurnCompletedAtField(mainAgentRecord?.turnCompletedAt, statusState),
    subagents,
    // Only a row its background shells hold open names them; a turn in progress does not.
    backgroundCommands:
      statusState === 'working' && options.workingMode === 'monitoring'
        ? normalizeBackgroundCommandsField(
            state.claudeRunningNonAgentTasksByPaneKey.get(paneKey),
            statusState
          )
        : undefined,
    mainAgent,
    ...(statusState !== 'done' &&
    (options.claudeTaskWakeupPending === 'notification' ||
      options.claudeTaskWakeupPending === 'finishing-turn')
      ? { claudeTaskWakeupPending: options.claudeTaskWakeupPending }
      : {})
  }
}
