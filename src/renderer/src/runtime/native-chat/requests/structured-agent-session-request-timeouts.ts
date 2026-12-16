import { AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS } from '../../../../../shared/agent-session/lifecycle/resume/agent-session-restart-continue-timeout'
import { AGENT_SESSION_CONVERSATION_COMMAND_TIMEOUT_MS } from '../../../../../shared/agent-session/conversation-context/agent-session-conversation-command'
import { AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS } from '../../../../../shared/agent-session/options/model-catalog/agent-model-catalog-request-timeout'

export const STRUCTURED_AGENT_SESSION_METHOD_TIMEOUT_MS: ReadonlyMap<string, number> = new Map([
  ['agentSession.conversationCommand', AGENT_SESSION_CONVERSATION_COMMAND_TIMEOUT_MS],
  // The host may start an agent at rest before rewinding it, as it does for a command.
  ['agentSession.rewind', 195_000],
  ['agentSession.modelCatalog', AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS],
  ['agentSession.sleepWorkspace', 120_000],
  // It stops an idle agent and finds the chat's transcripts in a history scan before answering.
  ['agentSession.delete', 120_000],
  // Two checkpoint lookups and a Git read answer it; a slower host leaves the row opening the current file.
  ['agentSession.turnDiffBounds', 10_000],
  // A cold Codex read or a Claude sign-in finish (exchange, reconnect, re-read) can run long.
  ['agentSession.mcp', 90_000],
  // Claude may ask the person first; the host gives up on the call after five minutes.
  ['agentSession.mcpAppCallTool', 310_000],
  ['agentSession.restartContinue', AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS],
  // The host's own launch continuation runs the same starts before it answers.
  ['agentSession.restartLaunchSettled', AGENT_SESSION_RESTART_CONTINUE_TIMEOUT_MS]
])
