import {
  type AgentSessionInteractionMode,
  isAgentSessionInteractionMode
} from '../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'

const pendingBySession = new Map<string, AgentSessionInteractionMode>()

export function markPendingInteractionMode(sessionId: string, value: string): void {
  if (isAgentSessionInteractionMode(value)) {
    pendingBySession.set(sessionId, value)
  }
}

export function clearPendingInteractionMode(sessionId: string, value?: string): void {
  if (value === undefined || pendingBySession.get(sessionId) === value) {
    pendingBySession.delete(sessionId)
  }
}

export function pendingInteractionMode(
  sessionId: string,
  saved: string | undefined
): AgentSessionInteractionMode | undefined {
  const value = pendingBySession.get(sessionId)
  if (value === undefined) {
    return undefined
  }
  if (saved !== value) {
    pendingBySession.delete(sessionId)
    return undefined
  }
  return value
}
