import {
  basicCatalog,
  createA2UIEngine,
  type A2UIEngine,
  type UserAction
} from '@genui/a2ui-react-native'

// One engine per session: a later turn's updateComponents fence lands on the surface an earlier
// fence's host renders (the desktop's processor-registry mirror).
const engines = new Map<string, A2UIEngine>()
// A re-fed createSurface for a live surfaceId fails as one error envelope, so remounts and replays feed once.
const fedSources = new Set<string>()

export function getMobileA2uiEngine(
  sessionId: string,
  onUserAction: (action: UserAction) => void
): A2UIEngine {
  const existing = engines.get(sessionId)
  if (existing) {
    return existing
  }
  const engine = createA2UIEngine({ catalogs: [basicCatalog], onUserAction })
  engines.set(sessionId, engine)
  return engine
}

/** True the first time a key is claimed; the release clears the session's keys so a remount re-feeds. */
export function claimFedSource(key: string): boolean {
  if (fedSources.has(key)) {
    return false
  }
  fedSources.add(key)
  return true
}

export function releaseMobileA2uiSession(sessionId: string | null): void {
  if (sessionId === null) {
    return
  }
  engines.get(sessionId)?.reset()
  engines.delete(sessionId)
  for (const key of fedSources) {
    if (key.startsWith(`${sessionId}|`)) {
      fedSources.delete(key)
    }
  }
}
