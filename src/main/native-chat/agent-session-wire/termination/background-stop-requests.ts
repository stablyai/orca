/** When a person last asked each chat to stop its background work, on this host's clock: an ended
 *  task it stopped is no news to wake its agent for. */
const stopRequestedAt = new Map<string, number>()
const stopListeners = new Set<(sessionId: string) => void>()
/** When a chat last committed a manual background-task dismissal (exit unobserved, not Stop).
 *  Intentionally session-scoped like `stopRequestedAt` (matching `WorkerBackgroundWaits`): dismissing
 *  one command in a multi-command wait suppresses "task finished" mail while `reportChatFinish` still settles. */
const dismissedAt = new Map<string, number>()
const dismissListeners = new Set<(sessionId: string) => void>()
const MAX_SESSIONS = 256

function recordSessionEvent(
  timestamps: Map<string, number>,
  listeners: Set<(sessionId: string) => void>,
  sessionId: string,
  at: number
): void {
  timestamps.delete(sessionId)
  timestamps.set(sessionId, at)
  if (timestamps.size > MAX_SESSIONS) {
    const oldest = timestamps.keys().next().value
    if (oldest !== undefined) {
      timestamps.delete(oldest)
    }
  }
  for (const listener of listeners) {
    listener(sessionId)
  }
}

export function onBackgroundStopRequested(listener: (sessionId: string) => void): () => void {
  stopListeners.add(listener)
  return () => stopListeners.delete(listener)
}

export function noteBackgroundStopRequested(sessionId: string, at = Date.now()): void {
  recordSessionEvent(stopRequestedAt, stopListeners, sessionId, at)
}

export function backgroundStopRequestedSince(sessionId: string, since: number): boolean {
  return (stopRequestedAt.get(sessionId) ?? -Infinity) >= since
}

export function onBackgroundDismissed(listener: (sessionId: string) => void): () => void {
  dismissListeners.add(listener)
  return () => dismissListeners.delete(listener)
}

export function noteBackgroundDismissed(sessionId: string, at = Date.now()): void {
  recordSessionEvent(dismissedAt, dismissListeners, sessionId, at)
}

export function backgroundDismissedSince(sessionId: string, since: number): boolean {
  return (dismissedAt.get(sessionId) ?? -Infinity) >= since
}
