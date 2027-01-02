import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { rowHoldsOtherCodexThread } from '#shared/agent-hook-listener/providers/codex/codex-ephemeral-threads'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import { isStaleGrokTurnEnd } from './stale-grok-turn-end'

// A restarted relay can lose a /side start or a hidden recap prompt while the desktop retains the pane.
// SessionStart passes because the relay already filters it to new conversations.
function isRelayedCodexSideThreadHook(
  previous: EnrichedAgentHookEventPayload,
  incoming: AgentHookEventPayload
): boolean {
  const sessionId = incoming.providerSession?.id
  return Boolean(
    incoming.connectionId &&
    incoming.payload.agentType === 'codex' &&
    !incoming.toolAgentId &&
    incoming.hookEventName !== 'SessionStart' &&
    sessionId &&
    !incoming.providerSession?.transcriptPath &&
    (previous.payload.state !== 'done' || incoming.unboundCodexStop) &&
    rowHoldsOtherCodexThread(previous, sessionId, incoming.unboundCodexStop)
  )
}

/** A hook from a turn other than the one the row tracks, which must leave the row as it is. */
export function isForeignTurnHook(
  previous: EnrichedAgentHookEventPayload,
  incoming: AgentHookEventPayload
): boolean {
  return isStaleGrokTurnEnd(previous, incoming) || isRelayedCodexSideThreadHook(previous, incoming)
}
