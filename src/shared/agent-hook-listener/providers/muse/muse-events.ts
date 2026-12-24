import { isAskUserQuestionTool } from '../../../agent-status/lifecycle/agent-question-answered-intent'
import {
  normalizeAgentStatusPayload,
  type AgentStatusState,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import {
  continueMainAgentStatus,
  foldAgentLeadStatus
} from '../../../agent-status/lifecycle/agent-lead-status-fold'
import { readMuseStartingEffort, settleMuseEffortChange } from './muse-live-effort'
import {
  applyMuseChildHook,
  hideMuseChildApprovals,
  isMuseChildPollReplay,
  museChildApproval,
  museChildOfHook,
  museChildWorkLiveness,
  noteMuseMainHook,
  publishMuseChildHook,
  retireStoppedMuseChildren,
  startMuseChild,
  stopMuseChild
} from './muse-child-hooks'
import {
  createMuseSessionLogState,
  museRunCompleted,
  readMusePendingUserInput
} from './muse-session-log'
import type { AgentMainAgentStatus } from '../../../agent-status/lifecycle/main-agent-status'
import type { HookListenerState } from '../../listener-state'
import type { MusePaneState } from './muse-pane-state'
import {
  resolvePrompt,
  resolveToolState,
  shouldIgnoreCompactContinuationUserPromptSubmit
} from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'
import { readString } from '../../tool-input-preview'

function getMusePaneState(state: HookListenerState, paneKey: string): MusePaneState {
  let pane = state.musePaneStateByPaneKey.get(paneKey)
  if (!pane) {
    pane = { childIds: new Map(), runningChildren: new Map() }
    state.musePaneStateByPaneKey.set(paneKey, pane)
  }
  return pane
}

export function hasMuseSessionLog(state: HookListenerState, paneKey: string): boolean {
  return state.musePaneStateByPaneKey.get(paneKey)?.log !== undefined
}

export function normalizeMuseEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  if (shouldIgnoreCompactContinuationUserPromptSubmit(eventName, promptText)) {
    return null
  }

  const pane = getMusePaneState(state, paneKey)
  if (eventName === 'SubagentStop') {
    stopMuseChild(pane, hookPayload)
    return null
  }
  const childId = eventName === 'SubagentStart' ? undefined : museChildOfHook(pane, hookPayload)
  const isChildHook = eventName === 'SubagentStart' || childId !== undefined
  const step = isChildHook
    ? readMuseChildStep(state, pane, eventName, paneKey, hookPayload, childId)
    : readMuseMainStep(pane, eventName, hookPayload)
  if (!step) {
    return null
  }
  let { stateName, toolEventName, toolPayload } = step

  if (stateName === 'working' && pane.log) {
    // Muse emits no request_user_input hook; only the session log proves its wait.
    const turnId = isChildHook ? pane.lastMainHook?.turnId : readString(hookPayload, 'turn_id')
    const pendingInput = readMusePendingUserInput(pane.log, turnId)
    if (!isChildHook) {
      void settleMuseEffortChange(pane.log.effort, readString(hookPayload, 'model'))
    }
    if (pendingInput) {
      stateName = 'waiting'
      toolEventName = 'PreToolUse'
      toolPayload = {
        tool_name: 'request_user_input',
        tool_input: { questions: pendingInput.questions }
      }
    } else if (eventName === 'UserPromptSubmit' && museRunCompleted(pane.log, turnId)) {
      // Muse answers a session's opening greeting itself: no model call and no Stop.
      stateName = 'done'
    }
  }

  if (!isChildHook) {
    noteMuseMainHook(pane, eventName, hookPayload, stateName)
  } else if (pane.mainAgent?.state === 'waiting' && stateName !== 'waiting') {
    retireStoppedMuseChildren(pane)
  }
  const interrupted =
    eventName === 'Interrupt' || (eventName === 'Stop' && hookPayload['is_interrupt'] === true)
      ? true
      : undefined
  if (!isChildHook || pane.mainAgent?.state !== stateName) {
    pane.mainAgent = continueMainAgentStatus(
      pane.mainAgent,
      {
        state: stateName,
        outcome: interrupted ? 'cancellation' : eventName === 'StopFailure' ? 'failure' : undefined
      },
      Date.now()
    )
  }
  return buildMuseRow(state, pane, pane.mainAgent, paneKey, {
    eventName,
    promptText: isChildHook ? '' : promptText,
    model: step.model,
    toolEventName,
    toolPayload,
    interrupted
  })
}

/** What a hook says about the main agent, before the session log is read. */
type MuseStep = {
  stateName: AgentStatusState
  model: string | undefined
  toolEventName: unknown
  toolPayload: Record<string, unknown>
}

function readMuseMainStep(
  pane: MusePaneState,
  eventName: unknown,
  hookPayload: Record<string, unknown>
): MuseStep | null {
  if (eventName === 'SessionStart' || eventName === 'SessionEnd') {
    // Why: the session was replaced; the transcript poll's replay of a held Stop then reaches done.
    pane.runningChildren.clear()
  }
  const sessionId = readString(hookPayload, 'session_id')
  if (eventName === 'SessionEnd') {
    pane.endedSessionId = sessionId
  } else if (eventName === 'SessionStart' && sessionId === pane.endedSessionId) {
    pane.endedSessionId = undefined
  }
  if (sessionId && pane.log?.sessionId !== sessionId) {
    pane.log = createMuseSessionLogState(sessionId)
  }
  if (eventName === 'SessionStart' && pane.log) {
    pane.log.effort = {}
    void readMuseStartingEffort(pane.log.effort, readString(hookPayload, 'model'))
  }

  const toolName = readString(hookPayload, 'tool_name')
  let toolEventName = eventName
  let toolPayload = hookPayload
  let stateName: 'working' | 'waiting' | 'done'
  switch (eventName) {
    case 'UserPromptSubmit':
      stateName = 'working'
      pane.pendingApproval = undefined
      hideMuseChildApprovals(pane)
      break
    case 'PostToolUse':
    case 'PostToolUseFailure':
      stateName = 'working'
      pane.pendingApproval = undefined
      break
    case 'PreToolUse':
      // Keep pendingApproval: the transcript poll replays this body while the approval is visible.
      stateName = isAskUserQuestionTool(toolName) ? 'waiting' : 'working'
      break
    case 'Interrupt': {
      if ((readString(hookPayload, 'turn_id') ?? '') < (pane.lastMainHook?.turnId ?? '')) {
        // Muse does not wait for this hook, so a newer turn can already be running. Turn ids sort by age.
        return null
      }
      const isPollReplay = pane.mainAgent?.outcome === 'cancellation'
      if (!isPollReplay && museChildWorkLiveness(pane, Date.now()) === null) {
        // Interrupt inference settles a row nothing else holds.
        pane.mainAgent = continueMainAgentStatus(
          pane.mainAgent,
          { state: 'done', outcome: 'cancellation' },
          Date.now()
        )
        return null
      }
      stateName = 'done'
      pane.pendingApproval = undefined
      break
    }
    case 'PermissionRequest':
      pane.pendingApproval = { toolName, toolInput: hookPayload.tool_input }
      return null
    case 'Notification':
      if (hookPayload.notification_type !== 'permission_prompt') {
        return null
      }
      stateName = 'waiting'
      toolEventName = 'PermissionRequest'
      toolPayload = {
        ...hookPayload,
        tool_name: pane.pendingApproval?.toolName,
        tool_input: pane.pendingApproval?.toolInput
      }
      break
    case 'Stop':
    case 'StopFailure':
      stateName = 'done'
      pane.pendingApproval = undefined
      break
    default:
      return null
  }

  return { stateName, model: readString(hookPayload, 'model'), toolEventName, toolPayload }
}

/** A child's hook never changes the main agent's status; null when the row need not be rebuilt from it. */
function readMuseChildStep(
  state: HookListenerState,
  pane: MusePaneState,
  eventName: unknown,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  childId: string | undefined
): MuseStep | null {
  const previous = state.lastStatusByPaneKey.get(paneKey)?.payload
  const row = previous?.agentType === 'muse' ? previous : undefined
  // A restart loses the pane's copy, and an inferred interrupt settles the row without a hook.
  const mustRebuild = !pane.mainAgent || row?.state === 'done'
  if (mustRebuild) {
    pane.mainAgent =
      row?.mainAgent ??
      continueMainAgentStatus(
        pane.mainAgent,
        {
          state: row?.state ?? 'working',
          outcome: row?.interrupted ? 'cancellation' : undefined
        },
        Date.now()
      )
  }
  const isPollReplay = isMuseChildPollReplay(pane, eventName, hookPayload)
  const applied = childId
    ? applyMuseChildHook(pane, childId, eventName, hookPayload, mustRebuild)
    : startMuseChild(pane, hookPayload, mustRebuild)
  const mainState = pane.mainAgent?.state
  if (
    !applied ||
    !mainState ||
    (mainState === 'waiting' && !isPollReplay) ||
    !publishMuseChildHook(pane, eventName, hookPayload)
  ) {
    return null
  }
  return {
    // Only an open question makes a replayed child hook wait, and the session log is about to settle that.
    stateName: mainState === 'waiting' ? 'working' : mainState,
    model: row?.model,
    toolEventName: undefined,
    toolPayload: {}
  }
}

function buildMuseRow(
  state: HookListenerState,
  pane: MusePaneState,
  mainAgent: AgentMainAgentStatus,
  paneKey: string,
  event: {
    eventName: unknown
    promptText: string
    model: string | undefined
    toolEventName: unknown
    toolPayload: Record<string, unknown>
    interrupted?: true
  }
): ParsedAgentStatusPayload | null {
  const { eventName } = event
  // Why: lead verdicts never retire background subagents; only their own end, inactivity or the session's does.
  const resolution = foldAgentLeadStatus({
    leadState: mainAgent.state,
    childWorkLiveness: museChildWorkLiveness(pane, Date.now())
  })
  const heldOpen = resolution.stateName !== mainAgent.state
  const childApproval =
    heldOpen && resolution.stateName === 'waiting' ? museChildApproval(pane) : undefined
  const snapshot = resolveToolState(
    state,
    paneKey,
    childApproval
      ? extractToolFields('muse', 'PermissionRequest', {
          tool_name: childApproval.toolName,
          tool_input: childApproval.toolInput
        })
      : extractToolFields('muse', event.toolEventName, event.toolPayload),
    { resetOnNewTurn: isNewTurnEvent('muse', eventName) }
  )

  return normalizeAgentStatusPayload({
    state: resolution.stateName,
    // Notification message is status copy, never the user prompt.
    prompt: resolvePrompt(state, paneKey, eventName === 'Notification' ? '' : event.promptText, {
      resetOnNewTurn: isNewTurnEvent('muse', eventName)
    }),
    agentType: 'muse',
    model: event.model,
    toolName: snapshot.toolName,
    toolInput: snapshot.toolInput,
    interactivePrompt: snapshot.interactivePrompt,
    lastAssistantMessage: snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: snapshot.lastAssistantMessageIsToolOutput,
    interrupted: event.interrupted,
    // Published while held or on StopFailure so unheld Stop rows keep existing interrupt handling.
    ...(heldOpen || eventName === 'StopFailure' ? { mainAgent } : {})
  })
}
