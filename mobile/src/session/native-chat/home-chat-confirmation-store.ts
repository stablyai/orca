import { useSyncExternalStore } from 'react'

/** A listed Home Chat the host hasn't confirmed yet: it shows, but nothing may be sent to it. */
export type HomeChatCheck =
  | { status: 'checking' }
  /** `reason`: the host's own words when it refused. */
  | { status: 'failed'; reason: string | null; retry: () => void }

const checks = new Map<string, HomeChatCheck>()
const listeners = new Set<() => void>()

export function setHomeChatCheck(sessionId: string, check: HomeChatCheck | null): void {
  if (check) {
    checks.set(sessionId, check)
  } else {
    checks.delete(sessionId)
  }
  listeners.forEach((listener) => listener())
}

export function isHomeChatUnconfirmed(sessionId: string | null | undefined): boolean {
  return Boolean(sessionId && checks.has(sessionId))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function useHomeChatCheck(sessionId: string | null | undefined): HomeChatCheck | null {
  const read = () => (sessionId ? (checks.get(sessionId) ?? null) : null)
  return useSyncExternalStore(subscribe, read, read)
}

export const TRACKED_AGENT_SESSION_READS = new Set([
  'agentSession.history',
  'agentSession.options',
  'agentSession.currentRequests',
  'agentSession.modelCatalog',
  'agentSession.accountUsage'
])

// Everything else could reach a chat that is no longer the bot's Home Chat.
const UNCONFIRMED_CHAT_READS = new Set([
  ...TRACKED_AGENT_SESSION_READS,
  'agentSession.hold',
  'agentSession.release',
  'agentSession.liveTextShown'
])

function sessionIdOf(params: unknown): string | null {
  if (typeof params !== 'object' || params === null) {
    return null
  }
  if ('envelope' in params) {
    return sessionIdOf(params.envelope)
  }
  return 'sessionId' in params && typeof params.sessionId === 'string' ? params.sessionId : null
}

/** The chat a call could change; null for a read of it, or a call that names no chat. */
export function chatWrittenBy(method: string, params: unknown): string | null {
  return UNCONFIRMED_CHAT_READS.has(method) ? null : sessionIdOf(params)
}
