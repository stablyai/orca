import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import {
  sameMessageOwner,
  validMessageTime
} from '../../../shared/agent-status/contracts/agent-message-time'
import { leadReplyOf } from './server-accepted-reply'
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
  turnEndedAt: number | undefined,
  observedAt: number
): { latestMessageAt?: number } {
  const retained = validMessageTime(previous?.latestMessageAt)
  // Relays strip the event-local reply candidate but can forward a dated, changed preview.
  const relayReply =
    event.connectionId !== null &&
    event.toolAgentId === undefined &&
    event.payload.lastAssistantMessage !== previous?.payload.lastAssistantMessage
  const replyAt =
    !event.isReplay && leadReplyOf(event)?.trim()
      ? (turnEndedAt ?? observedAt)
      : relayReply &&
          event.payload.lastAssistantMessage?.trim() &&
          !event.payload.lastAssistantMessageIsToolOutput
        ? turnEndedAt
        : undefined
  const promptAt = event.payload.prompt.trim() ? validMessageTime(turnStartedAt) : undefined
  const latestMessageAt =
    Math.max(retained ?? 0, promptAt ?? 0, validMessageTime(replyAt) ?? 0) || undefined
  return latestMessageAt === undefined ? {} : { latestMessageAt }
}
