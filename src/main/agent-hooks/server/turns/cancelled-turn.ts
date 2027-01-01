import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { setClaudeMainAgentTurnState } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-roster-state'
import { markCodexLeadTurnInterrupted } from '#shared/agent-hook-listener/providers/codex/codex-state'
import { statusHarnessOf } from '#shared/agent-status/contracts/agent-status-types'
import { sameAgentStatusTerminalOwner } from '#shared/agent-status/identity/agent-status-terminal-owner'

/** The refused event already changed its producer's records; put the cancelled turn back there. */
export function keepCancelledTurn(
  state: HookListenerState,
  previous: AgentHookEventPayload | undefined,
  refused: AgentHookEventPayload
): void {
  if (
    refused.connectionId === null &&
    statusHarnessOf(refused.payload) === 'claude' &&
    previous?.connectionId === null &&
    previous.payload.mainAgent?.state === 'done' &&
    sameAgentStatusTerminalOwner(previous, refused)
  ) {
    // A refused late hook already mutated the local producer; keep its idle lease clock.
    setClaudeMainAgentTurnState(state, refused.paneKey, previous.payload.mainAgent)
  }
  if (refused.payload.agentType === 'codex' && refused.payload.state === 'working') {
    markCodexLeadTurnInterrupted(state, refused.paneKey)
  }
}
