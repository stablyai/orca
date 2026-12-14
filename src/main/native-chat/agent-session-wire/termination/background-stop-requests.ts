/** When a person last asked each chat to stop its background work, on this host's clock: an ended
 *  task it stopped is no news to wake its agent for. */
const stopRequestedAt = new Map<string, number>()
const stopListeners = new Set<(sessionId: string) => void>()
const MAX_SESSIONS = 256

export function onBackgroundStopRequested(listener: (sessionId: string) => void): () => void {
  stopListeners.add(listener)
  return () => stopListeners.delete(listener)
}

export function noteBackgroundStopRequested(sessionId: string, at = Date.now()): void {
  stopRequestedAt.delete(sessionId)
  stopRequestedAt.set(sessionId, at)
  if (stopRequestedAt.size > MAX_SESSIONS) {
    const oldest = stopRequestedAt.keys().next().value
    if (oldest !== undefined) {
      stopRequestedAt.delete(oldest)
    }
  }
  for (const listener of stopListeners) {
    listener(sessionId)
  }
}

export function backgroundStopRequestedSince(sessionId: string, since: number): boolean {
  return (stopRequestedAt.get(sessionId) ?? -Infinity) >= since
}
