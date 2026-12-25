import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { retainLeadTimestamp } from '#shared/agent-hook-listener/transcript-poll-policy'
import type { IncomingAgentHookEvent } from './incoming-hook-event'

export type NormalizedLocalHook = {
  event: AgentHookEventPayload | null
  onAccepted?: () => void
  /** A Stop without its text whose transcript normalize skipped; read it off the event loop. */
  stopTranscriptPath?: string
  /** A Droid Stop's transcript, read off the event loop for the turn verdict Droid appends after it. */
  droidVerdictTranscriptPath?: string
}

export function stampReplayedHookTimestamp(
  incoming: IncomingAgentHookEvent,
  receivedAt: number | undefined,
  previous?: AgentHookEventPayload
): IncomingAgentHookEvent {
  const mainAgent = incoming.payload.mainAgent
  if (
    !incoming.isReplay ||
    !receivedAt ||
    !Number.isFinite(receivedAt) ||
    receivedAt <= 0 ||
    !mainAgent
  ) {
    return incoming
  }
  if (
    incoming.toolAgentId ||
    incoming.hookEventName?.startsWith('Subagent') ||
    incoming.teammateName
  ) {
    return retainLeadTimestamp(incoming, previous)
  }
  return {
    ...incoming,
    payload: { ...incoming.payload, mainAgent: { ...mainAgent, stateStartedAt: receivedAt } }
  }
}
