import {
  mainAgentDoneAt,
  mainAgentState
} from '../../../shared/agent-status/lifecycle/main-agent-status'
import { isNewTurnEvent } from '../../../shared/agent-hook-listener/provider-event-routing'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { ParsedAgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'
import type { EnrichedAgentHookEventPayload } from './server-types'

/** Preserve eligible cached session and main-agent fields when a terminal event keeps the same run. */
export function resolvePreservedTerminalStatusFields(
  previous: EnrichedAgentHookEventPayload | undefined,
  payload: ParsedAgentStatusPayload,
  newRun: boolean
) {
  const claimedAgentType =
    payload.agentType && payload.agentType !== 'unknown' ? payload.agentType : undefined
  const preservedProviderSession =
    previous?.providerSession &&
    (claimedAgentType === undefined || claimedAgentType === previous.payload.agentType) &&
    (previous.payload.state !== 'done' ||
      payload.state === 'done' ||
      previous.observation?.origin === 'launch' ||
      (!newRun && previous.providerSessionOnly !== true))
      ? previous.providerSession
      : undefined
  const preservedMainAgent =
    payload.mainAgent ??
    (previous?.payload.mainAgent &&
    previous.payload.state === payload.state &&
    (claimedAgentType === undefined || claimedAgentType === previous.payload.agentType)
      ? previous.payload.mainAgent
      : undefined)
  return { preservedProviderSession, preservedMainAgent }
}

/** Only live main-agent turn boundaries establish a start; replay and child events preserve it. */
export function resolveTurnStartedAt(
  previous: EnrichedAgentHookEventPayload | undefined,
  payload: AgentHookEventPayload,
  at: number
): number | undefined {
  if (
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
  ) {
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

/** The reply an event offers its lead's turn; a child's reply never answers it. */
export function leadReplyOf(event: AgentHookEventPayload): string | undefined {
  return event.toolAgentId === undefined ? event.replyCandidate : undefined
}

/** Admit a lead event's reply with the lead completion this row commits; otherwise keep the previous
 *  reply only for the same owner and lead turn. Returns `row` itself when nothing changes. */
export function withAcceptedReply(
  row: EnrichedAgentHookEventPayload,
  previous: EnrichedAgentHookEventPayload | undefined,
  leadReply: string | undefined,
  sameOwner: boolean
): EnrichedAgentHookEventPayload {
  // Readers name the turn the same way from the public row they selected.
  const leadTurnKey = mainAgentDoneAt({
    state: row.payload.state,
    stateStartedAt: row.stateStartedAt,
    mainAgent: row.payload.mainAgent
  })
  const carried = previous?.acceptedReply
  const accepted =
    leadTurnKey === undefined
      ? undefined
      : leadReply
        ? { text: leadReply, leadTurnKey }
        : sameOwner && carried?.leadTurnKey === leadTurnKey
          ? carried
          : undefined
  if (accepted === row.acceptedReply) {
    return row
  }
  const { acceptedReply: _stale, ...rest } = row
  return accepted ? { ...rest, acceptedReply: accepted } : rest
}
