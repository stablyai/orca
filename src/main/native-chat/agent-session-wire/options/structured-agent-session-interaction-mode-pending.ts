import {
  type AgentSessionInteractionMode,
  isAgentSessionInteractionMode
} from '../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'

export type PendingInteractionMode = {
  value: AgentSessionInteractionMode
  version: number
}

let nextVersion = 0
const pendingBySession = new Map<string, PendingInteractionMode>()

export function markPendingInteractionMode(sessionId: string, value: string): void {
  if (isAgentSessionInteractionMode(value)) {
    pendingBySession.set(sessionId, { value, version: ++nextVersion })
  }
}

export function pendingInteractionModeEntry(sessionId: string): PendingInteractionMode | undefined {
  return pendingBySession.get(sessionId)
}

export function pendingInteractionModeVersion(sessionId: string): number {
  return pendingBySession.get(sessionId)?.version ?? 0
}

export function clearPendingInteractionMode(
  sessionId: string,
  value?: string,
  entry?: PendingInteractionMode
): void {
  const current = pendingBySession.get(sessionId)
  if (!current) {
    return
  }
  if (value !== undefined && current.value !== value) {
    return
  }
  if (entry !== undefined && current.version !== entry.version) {
    return
  }
  pendingBySession.delete(sessionId)
}

/** Accept a matching live observation only when it was captured at or after the pending pick. */
export function acknowledgePendingInteractionMode(
  sessionId: string,
  value: AgentSessionInteractionMode,
  observedVersion: number
): void {
  const current = pendingBySession.get(sessionId)
  if (current && current.value === value && current.version <= observedVersion) {
    pendingBySession.delete(sessionId)
  }
}

export function pendingInteractionMode(
  sessionId: string,
  saved: string | undefined
): PendingInteractionMode | undefined {
  const current = pendingBySession.get(sessionId)
  if (!current) {
    return undefined
  }
  if (saved !== current.value) {
    pendingBySession.delete(sessionId)
    return undefined
  }
  return current
}
