import { AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS } from '../../../../../shared/agent-session/lifecycle/resume/agent-session-restart-continue-timeout'
import { AGENT_SESSION_CONVERSATION_COMMAND_TIMEOUT_MS } from '../../../../../shared/agent-session/conversation-context/agent-session-conversation-command'
import { AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS } from '../../../../../shared/agent-session/options/model-catalog/agent-model-catalog-request-timeout'

// Two checkpoint lookups and a Git read answer it; a slower host leaves the row opening the current file.
export const TURN_DIFF_BOUNDS_TIMEOUT_MS = 10_000

export const STRUCTURED_AGENT_SESSION_METHOD_TIMEOUT_MS: ReadonlyMap<string, number> = new Map([
  ['agentSession.conversationCommand', AGENT_SESSION_CONVERSATION_COMMAND_TIMEOUT_MS],
  // The host may start an agent at rest before rewinding it, as it does for a command.
  ['agentSession.rewind', 195_000],
  ['agentSession.modelCatalog', AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS],
  ['agentSession.sleepWorkspace', 120_000],
  // It stops an idle agent and finds the chat's transcripts in a history scan before answering.
  ['agentSession.delete', 120_000],
  ['agentSession.turnDiffBounds', TURN_DIFF_BOUNDS_TIMEOUT_MS],
  // A cold Codex read or a Claude sign-in finish (exchange, reconnect, re-read) can run long.
  ['agentSession.mcp', 90_000],
  // Claude may ask the person first; the host gives up on the call after five minutes.
  ['agentSession.mcpAppCallTool', 310_000],
  ['agentSession.restartContinue', AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS],
  // The host's own launch continuation runs the same starts before it answers.
  ['agentSession.restartLaunchSettled', AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS]
])

/**
 * Resolves null when the read outlives its deadline. The RPC layer cuts off remote hosts only, so a
 * local host is bounded here; a result that arrives after the deadline is dropped.
 */
export function withinTurnDiffBoundsDeadline<T>(read: Promise<T>): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), TURN_DIFF_BOUNDS_TIMEOUT_MS)
    const settle = (value: T | null) => {
      clearTimeout(timer)
      resolve(value)
    }
    void read.then(settle, () => settle(null))
  })
}
