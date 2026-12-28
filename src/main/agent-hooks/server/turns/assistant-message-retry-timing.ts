import { AGENT_DONE_QUIET_MS } from '#shared/agent-status/lifecycle/agent-transitions'

export const ASSISTANT_MESSAGE_RETRY_ATTEMPTS = 5

export const ASSISTANT_MESSAGE_RETRY_MS = 50

// Copilot can write a turn's reply well after agentStop (a Fusion answer up to ~370 ms later).
// Retries end within the done quiet window, so a reply they find still reaches the banner and push.
export const COPILOT_STOP_REPLY_RETRY_ATTEMPTS = Math.floor(
  AGENT_DONE_QUIET_MS / ASSISTANT_MESSAGE_RETRY_MS
)
