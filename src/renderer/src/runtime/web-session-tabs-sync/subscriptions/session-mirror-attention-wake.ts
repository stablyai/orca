/** Lets a host's agent-attention notice reach the session mirrors that a hidden window parked. */

type SessionMirrorWaker = (environmentId: string) => void

const wakers = new Set<SessionMirrorWaker>()

export function registerSessionMirrorAttentionWaker(waker: SessionMirrorWaker): () => void {
  wakers.add(waker)
  return () => {
    wakers.delete(waker)
  }
}

/** A host said one of its agents finished or needs input; parked mirrors of it resume briefly so the notice lands now. */
export function wakeSessionMirrorsForAgentAttention(environmentId: string): void {
  for (const waker of wakers) {
    waker(environmentId)
  }
}
