import type { AgentSessionConversationName } from '#shared/agent-session/agent-session-wire'

/** The chat each moved one goes on as, by session id, from every host that said so. */
let movedChats: ReadonlyMap<string, string> = new Map()
const listeners = new Set<() => void>()

export function noteMovedChat({
  sessionId,
  movedTo,
  movedFrom
}: AgentSessionConversationName): void {
  const next = new Map(movedChats)
  if (movedTo?.state === 'moved') {
    next.set(sessionId, movedTo.sessionId)
  }
  if (movedFrom) {
    next.set(movedFrom, sessionId)
  }
  movedChats = next
  listeners.forEach((listener) => listener())
}

export const readMovedChats = () => movedChats

export function subscribeMovedChats(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
