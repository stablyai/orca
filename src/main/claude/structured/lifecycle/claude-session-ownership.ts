import type {
  ClaudeAcquisitionRegistry,
  ClaudeSession,
  ClaudeSessionExit
} from '../claude-structured-session-state'

/** Whether this adapter still tracks `sessionId` in any of its three collections. */
export function claudeSessionIsOwned(
  state: {
    acquisitions: ClaudeAcquisitionRegistry
    sessions: Map<string, ClaudeSession>
    exits: Map<string, ClaudeSessionExit>
  },
  sessionId: string
): boolean {
  return (
    state.acquisitions.get(sessionId) !== undefined ||
    state.sessions.has(sessionId) ||
    state.exits.has(sessionId)
  )
}
