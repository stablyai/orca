// One agent session's source key, which /clear and a restart keep: a terminal agent's pane, or a chat's
// Orca session id, which the host answers with its `/clear` root.
import { botHostTarget } from '@/lib/bot-hosts'
import { resolveStructuredSessionOrcaSessionId } from '@/runtime/native-chat/orchestration/structured-session-orca-session-id'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type ActivityChatSession = { sessionId: string; hostId: ExecutionHostId }

const roots = new Map<string, string>()
const pending = new Set<string>()
const listeners = new Set<() => void>()
let version = 0

export function subscribeActivitySessionRoots(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const readActivitySessionRootsVersion = (): number => version

const ownAddress = (sessionId: string): string =>
  isOrcaSessionId(sessionId) ? formatOrcaSessionAddress(sessionId) : sessionId

export function activityChatSessionKey(sessionId: string): string {
  return `session:${roots.get(sessionId) ?? ownAddress(sessionId)}`
}

export function activitySessionKey(paneKey: string): string {
  const sessionId = chatPaneKeySessionId(paneKey)
  return sessionId ? activityChatSessionKey(sessionId) : `session:${paneKey}`
}

/** Asks each chat's host for its root once; a failed read is asked again at the next request. */
export function requestActivitySessionRoots(chats: readonly ActivityChatSession[]): void {
  for (const { sessionId, hostId } of chats) {
    if (roots.has(sessionId) || pending.has(sessionId) || !isOrcaSessionId(sessionId)) {
      continue
    }
    pending.add(sessionId)
    void resolveStructuredSessionOrcaSessionId(botHostTarget(hostId), sessionId)
      .then((root) => {
        const address = root ?? ownAddress(sessionId)
        roots.set(sessionId, address)
        if (address !== ownAddress(sessionId)) {
          version += 1
          listeners.forEach((listener) => listener())
        }
      })
      .catch((error: unknown) => console.warn('[activity] chat root read failed', error))
      .finally(() => pending.delete(sessionId))
  }
}
