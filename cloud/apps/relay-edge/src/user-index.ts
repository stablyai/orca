// The host object's side of the erasure index (user-hosts.ts). Dark: only the edge-native
// director's assign writes it, and only while the director endpoints are configured
// (DIRECTOR_HOSTNAME, director-config.ts); no other path touches the pending marker.
// The marker is written before any call, so a failed or interrupted write is retried from the
// object's alarm until the index acknowledges it. Per user it keeps only the latest wanted state
// (an add or a remove), so a host that switches accounts back and forth converges.

export const USER_INDEX_PENDING_KEY = 'userIndexPending'
// The user this object last queued an add for. The assignment row cannot stand in for it: a legacy
// write changes the row's user without touching the index.
export const USER_INDEX_OWNER_KEY = 'userIndexOwner'
export const USER_INDEX_RETRY_MIN_MS = 30_000
export const USER_INDEX_RETRY_MAX_MS = 60 * 60 * 1000

export type UserIndexOp = 'add' | 'remove'
export type UserIndexPending = {
  relayHostId: string
  ops: Record<string, UserIndexOp>
  // Failed attempts so far, and when the alarm tries next.
  attempts: number
  retryAt: number
}

// The index writes one director-native assign needs: the asking user holds the host; every
// earlier user (the one last indexed, the one the row names) no longer does. Absent entries: no
// such earlier owner.
export function userIndexOps(
  userId: string,
  previousUserIds: readonly (string | null | undefined)[]
): Record<string, UserIndexOp> {
  const ops: Record<string, UserIndexOp> = {}
  for (const previous of previousUserIds) {
    if (previous != null && previous !== userId) {
      ops[previous] = 'remove'
    }
  }
  ops[userId] = 'add'
  return ops
}

// Merges new writes into what is still pending. Due at once: the alarm makes the first attempt,
// so the client's assign never waits on the index.
export function mergePending(
  pending: UserIndexPending | undefined,
  relayHostId: string,
  ops: Record<string, UserIndexOp>,
  now: number
): UserIndexPending {
  const kept = pending?.relayHostId === relayHostId ? pending.ops : {}
  return { relayHostId, ops: { ...kept, ...ops }, attempts: 0, retryAt: now }
}

// After a failed attempt: only the ops still unacknowledged, retried with capped backoff.
export function afterFailure(
  pending: UserIndexPending,
  remaining: Record<string, UserIndexOp>,
  now: number
): UserIndexPending {
  const attempts = pending.attempts + 1
  const delay = Math.min(USER_INDEX_RETRY_MIN_MS * 2 ** (attempts - 1), USER_INDEX_RETRY_MAX_MS)
  return { ...pending, ops: remaining, attempts, retryAt: now + delay }
}
