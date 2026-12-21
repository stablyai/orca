type RefLike<T> = { current: T }

const STOPPED_SESSION_WAIT_MS = 1000
const MAX_EARLY_STOPPED_SESSION_IDS = 16

export function recordStoppedSession(
  sessionId: string,
  stoppedSessionIdsRef: RefLike<Set<string>>,
  stoppedResolversRef: RefLike<Map<string, () => void>>
): void {
  const resolver = stoppedResolversRef.current.get(sessionId)
  if (resolver) {
    stoppedResolversRef.current.delete(sessionId)
    resolver()
    return
  }

  // Abandoned startups may never await their stopped event; bound cached early IDs across sessions.
  stoppedSessionIdsRef.current.delete(sessionId)
  stoppedSessionIdsRef.current.add(sessionId)
  while (stoppedSessionIdsRef.current.size > MAX_EARLY_STOPPED_SESSION_IDS) {
    const oldest = stoppedSessionIdsRef.current.values().next().value
    if (!oldest) {
      break
    }
    stoppedSessionIdsRef.current.delete(oldest)
  }
}

export function waitForStoppedSession(
  sessionId: string,
  stoppedSessionIdsRef: RefLike<Set<string>>,
  stoppedResolversRef: RefLike<Map<string, () => void>>
): Promise<boolean> {
  if (stoppedSessionIdsRef.current.delete(sessionId)) {
    return Promise.resolve(true)
  }

  return new Promise((resolve) => {
    const timeoutId = window.setTimeout(() => {
      stoppedResolversRef.current.delete(sessionId)
      resolve(false)
    }, STOPPED_SESSION_WAIT_MS)
    stoppedResolversRef.current.set(sessionId, () => {
      window.clearTimeout(timeoutId)
      resolve(true)
    })
  })
}

export type DictationStoppedSessions = {
  record: (sessionId: string) => void
  cancel: (sessionId: string) => Promise<void>
  /** True only when the session's stopped event arrives before the timeout. */
  finish: (sessionId: string) => Promise<boolean>
}

export function createDictationStoppedSessions(): DictationStoppedSessions {
  const stoppedSessionIds = { current: new Set<string>() }
  const stoppedResolvers = { current: new Map<string, () => void>() }
  const wait = (sessionId: string) =>
    waitForStoppedSession(sessionId, stoppedSessionIds, stoppedResolvers)
  return {
    record: (sessionId) => recordStoppedSession(sessionId, stoppedSessionIds, stoppedResolvers),
    async cancel(sessionId) {
      await window.api.speech.cancelDictation(sessionId).catch(() => undefined)
      if (!stoppedResolvers.current.has(sessionId)) {
        void wait(sessionId)
      }
    },
    async finish(sessionId) {
      // The stop reply can precede the final transcript IPC. Only the stopped event confirms delivery.
      try {
        await window.api.speech.stopDictation(sessionId)
      } catch {
        await wait(sessionId)
        return false
      }
      return wait(sessionId)
    }
  }
}
