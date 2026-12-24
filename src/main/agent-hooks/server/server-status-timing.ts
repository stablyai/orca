import { isNewTurnEvent } from '../../../shared/agent-hook-listener/provider-event-routing'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import { isAgentStatusHeldOpenByChildWork } from '../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { mainAgentState } from '../../../shared/agent-status/lifecycle/main-agent-status'
import { resolveVisibleStateStartedAt } from '../../../shared/agent-status/lifecycle/agent-visible-state-started-at'
import type { EnrichedAgentHookEventPayload } from './server-types'

function isLiveMainAgentTurnBoundary(payload: AgentHookEventPayload): boolean {
  return (
    payload.source !== undefined &&
    payload.toolAgentId === undefined &&
    payload.isReplay !== true &&
    payload.providerSessionOnly !== true &&
    (payload.opensTurn === true || isNewTurnEvent(payload.source, payload.hookEventName)) &&
    !(
      payload.source === 'codex' &&
      payload.hookEventName === 'SessionStart' &&
      !payload.hasExplicitPrompt
    )
  )
}

/** Only live main-agent turn boundaries establish a start; replay and child events preserve it. */
export function resolveTurnStartedAt(
  previous: EnrichedAgentHookEventPayload | undefined,
  payload: AgentHookEventPayload,
  at: number
): number | undefined {
  if (isLiveMainAgentTurnBoundary(payload)) {
    return payload.payload.sessionBoundary === true ? undefined : at
  }
  // An undated return to work cannot inherit the completed turn's start.
  if (
    previous &&
    mainAgentState(previous.payload) === 'done' &&
    mainAgentState(payload.payload) !== 'done'
  ) {
    return undefined
  }
  return previous?.turnStartedAt
}

export function resolveHookStatusStateClocks(input: {
  previousTurn: EnrichedAgentHookEventPayload | undefined
  payload: AgentHookEventPayload
  transitionAt: number
  commandCodeNewTurn: boolean
}): { stateStartedAt: number; visibleStateStartedAt: number } {
  const { previousTurn, payload, transitionAt, commandCodeNewTurn } = input
  const stateStartedAt =
    previousTurn && previousTurn.payload.state === payload.payload.state && !commandCodeNewTurn
      ? previousTurn.stateStartedAt
      : transitionAt
  const liveLeadTurnUnderChildHold =
    previousTurn !== undefined &&
    previousTurn.payload.state === 'working' &&
    payload.payload.state === 'working' &&
    isAgentStatusHeldOpenByChildWork(previousTurn.payload) &&
    isLiveMainAgentTurnBoundary(payload) &&
    payload.payload.sessionBoundary !== true &&
    mainAgentState(payload.payload) !== 'done'
  const visibleStateStartedAt = resolveVisibleStateStartedAt({
    previous: previousTurn,
    next: payload.payload,
    stateStartedAt,
    transitionAt,
    forceReset: commandCodeNewTurn || liveLeadTurnUnderChildHold
  })
  return { stateStartedAt, visibleStateStartedAt }
}
