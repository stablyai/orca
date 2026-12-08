import {
  pickHostTurnEnd,
  type AgentStatusEntry
} from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { sameMessageOwner } from '../../../../../../shared/agent-status/contracts/agent-message-time'
import type {
  AgentStatusMetadata,
  AgentStatusRouting,
  AgentStatusPayload,
  AgentStatusTiming
} from '../contracts/agent-status-contract'

function previousLiveTurnContext(
  existing: AgentStatusEntry | undefined,
  agentType: AgentStatusEntry['agentType'],
  routing: AgentStatusRouting | undefined,
  metadata: AgentStatusMetadata | undefined,
  observation: AgentStatusPayload['observation']
): AgentStatusEntry | undefined {
  return existing &&
    !metadata?.authorityRestartId &&
    sameMessageOwner(existing, {
      agentType,
      connectionId:
        routing?.connectionId === undefined ? existing.connectionId : routing.connectionId,
      worktreeId: routing?.worktreeId ?? existing.worktreeId,
      providerSession: metadata?.providerSession,
      orcaSessionId: metadata?.orcaSessionId,
      observation
    })
    ? existing
    : undefined
}

export function resolveAgentStatusLiveEntryTiming(
  existing: AgentStatusEntry | undefined,
  agentType: AgentStatusEntry['agentType'],
  {
    payload,
    timing,
    routing,
    metadata,
    updatedAt
  }: {
    payload: AgentStatusPayload
    timing?: AgentStatusTiming
    routing?: AgentStatusRouting
    metadata?: AgentStatusMetadata
    updatedAt: number
  },
  commandCodeNewTurn: boolean
) {
  const previousTurn = previousLiveTurnContext(
    timing?.latestMessageAt === null ? undefined : existing,
    agentType,
    routing,
    metadata,
    payload.observation
  )
  const stateStartedAt =
    timing?.stateStartedAt ??
    (commandCodeNewTurn
      ? updatedAt
      : previousTurn && previousTurn.state === payload.state
        ? previousTurn.stateStartedAt
        : updatedAt)
  const turnStartedAt =
    timing?.turnStartedAt ??
    (previousTurn && previousTurn.state === payload.state ? previousTurn.turnStartedAt : undefined)
  const turnEnd =
    timing?.turnEndedAt !== undefined || timing?.turnEndDisposition !== undefined
      ? pickHostTurnEnd(timing)
      : previousTurn && previousTurn.state === payload.state
        ? pickHostTurnEnd(previousTurn)
        : {}
  return { stateStartedAt, turnStartedAt, turnEnd }
}
