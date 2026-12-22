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
