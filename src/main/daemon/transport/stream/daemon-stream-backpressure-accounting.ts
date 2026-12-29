export type ClientBacklog = {
  queuedChars: Map<string, number>
  queuedMetadataBytes: Map<string, number>
  pendingWriteBytes: Map<string, number>
  queuedSource?: ReadonlyMap<string, number>
  maxEntryBytes: number
}

export const EMPTY_SESSION_MAP: ReadonlyMap<string, number> = new Map()

/** Copies a session-byte map into a reusable target map to preserve snapshot semantics without Map allocation. */
export function copySessionMapInto(
  target: Map<string, number>,
  source: ReadonlyMap<string, number>,
  appended?: string
): number {
  if (appended !== undefined) {
    const value = source.get(appended)
    if (value !== undefined) {
      target.set(appended, value)
      return value
    }
  }
  target.clear()
  let max = 0
  for (const [sessionId, value] of source) {
    target.set(sessionId, value)
    max = Math.max(max, value)
  }
  return max
}

/** Accumulates queued and in-flight byte totals into reusable scratch collections without per-tick allocations. */
export function accumulateClientBacklogs(args: {
  clients: ReadonlyMap<string, ClientBacklog>
  bytesBySession: Map<string, number>
  pauseCandidates: string[]
  accountedSessions: Set<string>
  trackAccounted: boolean
  pressuredHighWaterBytes: number
  isDroppable: (sessionId: string) => boolean
  ownsSession: (clientId: string, sessionId: string) => boolean
}): number {
  const {
    clients,
    bytesBySession,
    pauseCandidates,
    accountedSessions,
    trackAccounted,
    pressuredHighWaterBytes,
    isDroppable,
    ownsSession
  } = args
  bytesBySession.clear()
  pauseCandidates.length = 0
  if (trackAccounted) {
    accountedSessions.clear()
  }
  const addSessionBytes = (sessionId: string, bytes: number): void => {
    const before = bytesBySession.get(sessionId) ?? 0
    bytesBySession.set(sessionId, before + bytes)
    if (before < pressuredHighWaterBytes && before + bytes >= pressuredHighWaterBytes) {
      pauseCandidates.push(sessionId)
    }
  }
  let total = 0
  for (const [clientId, client] of clients) {
    for (const [sessionId, chars] of client.queuedChars) {
      if (trackAccounted) {
        accountedSessions.add(sessionId)
      }
      // Background data has its own keep-tail budget; only its undroppable frames need pausing.
      if (isDroppable(sessionId)) {
        continue
      }
      const bytes = 2 * chars
      total += bytes
      if (ownsSession(clientId, sessionId)) {
        addSessionBytes(sessionId, bytes)
      }
    }
    for (const [sessionId, bytes] of client.queuedMetadataBytes) {
      if (trackAccounted) {
        accountedSessions.add(sessionId)
      }
      total += bytes
      if (ownsSession(clientId, sessionId)) {
        addSessionBytes(sessionId, bytes)
      }
    }
    for (const [sessionId, bytes] of client.pendingWriteBytes) {
      if (trackAccounted) {
        accountedSessions.add(sessionId)
      }
      total += bytes
      if (ownsSession(clientId, sessionId)) {
        addSessionBytes(sessionId, bytes)
      }
    }
  }
  return total
}
