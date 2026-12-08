import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import {
  latestTurnMessageTime,
  sameMessageOwner,
  validMessageTime
} from '../../../shared/agent-status/contracts/agent-message-time'
import type { EnrichedAgentHookEventPayload } from './server-types'

export function sameHookMessageOwner(
  previous: AgentHookEventPayload,
  next: AgentHookEventPayload
): boolean {
  return sameMessageOwner(
    {
      agentType: previous.payload.agentType,
      providerSession: previous.providerSession,
      worktreeId: previous.worktreeId,
      connectionId: previous.connectionId
    },
    {
      agentType: next.payload.agentType ?? previous.payload.agentType,
      providerSession: next.providerSession,
      worktreeId: next.worktreeId,
      connectionId: next.connectionId
    }
  )
}

/** A tool event may blank both previews while the conversation keeps its last message. */
export function terminalMessageTiming(
  previous: EnrichedAgentHookEventPayload | undefined,
  event: AgentHookEventPayload,
  turnStartedAt: number | undefined,
  turnEndedAt: number | undefined
): { latestMessageAt?: number } {
  const retained = validMessageTime(previous?.latestMessageAt)
  const messageAt = latestTurnMessageTime(event.payload, turnStartedAt, turnEndedAt)
  const latestMessageAt =
    messageAt === undefined ? retained : Math.max(messageAt, retained ?? messageAt)
  return latestMessageAt === undefined ? {} : { latestMessageAt }
}
