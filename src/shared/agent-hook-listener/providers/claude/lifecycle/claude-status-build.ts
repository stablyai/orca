import {
  normalizeAgentStatusPayload,
  type AgentStatusState,
  type AgentWorkingMode,
  type ParsedAgentStatusPayload
} from '../../../../agent-status/contracts/agent-status-types'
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
    hasEarlierTurns?: boolean
    claudeTaskWakeupPending?: ParsedAgentStatusPayload['claudeTaskWakeupPending']
    passiveWaitReason?: ParsedAgentStatusPayload['passiveWaitReason']
  }
): ParsedAgentStatusPayload | null {
  const newTurn = options.opensTurn === true || isNewTurnEvent('claude', eventName)
  // Roster refreshes read cached tool state without clearing live cards or previews.
  const snapshot = options.updateToolSnapshot
    ? resolveToolState(state, paneKey, extractToolFields('claude', eventName, hookPayload), {
        resetOnNewTurn: newTurn
      })
    : (state.lastToolByPaneKey.get(paneKey) ?? {})

  // Read mainAgent/verdict/turn stamp from one lead record; keep interruption there while child-held rows omit it.
  const mainAgentRecord = state.claudeLeadStateByPaneKey.get(paneKey)
  const tasks =
    options.workingMode === 'monitoring'
      ? state.claudeRunningNonAgentTasksByPaneKey.get(paneKey)
      : undefined
  // Validate directly to avoid hot-path stringify/parse overhead.
  return normalizeAgentStatusPayload({
    state: options.stateName,
    workingMode: options.workingMode,
    passiveWaitReason: options.passiveWaitReason,
    claudeTaskWakeupPending: options.claudeTaskWakeupPending,
    // Only lead events reset prompt labels; child refreshes retain them.
    prompt: resolvePrompt(state, paneKey, promptText, {
      resetOnNewTurn: options.updateToolSnapshot && newTurn
    }),
    agentType: 'claude',
    model: mainAgentRecord?.model,
    toolName: snapshot.toolName,
    toolInput: snapshot.toolInput,
    interactivePrompt: snapshot.interactivePrompt,
    lastAssistantMessage: snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: snapshot.lastAssistantMessageIsToolOutput,
    interrupted: mainAgentTurnInterrupted(mainAgentRecord),
    sessionBoundary: options.sessionBoundary,
    hasEarlierTurns: options.hasEarlierTurns,
    turnCompletedAt: mainAgentRecord?.turnCompletedAt,
    subagents: claudeRosterToSnapshots(
      state.claudeSubagentRosterByPaneKey.get(paneKey),
      state.claudeLaunchedBackgroundTasksByPaneKey.get(paneKey)
    ),
    // Only a row its background shells hold open names them; a turn in progress does not.
    backgroundCommands: tasks?.flatMap(({ command }) => command ?? []),
    claudeCommandsOnly:
      !!tasks?.length &&
      !state.claudeActiveSessionCronPaneKeys.has(paneKey) &&
      tasks.every((task) => task.interruptible),
    mainAgent: mainAgentRecord ? claudeMainAgentStatusForPayload(mainAgentRecord) : undefined
  })
}
