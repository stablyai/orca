import {
  basicCatalog,
  createA2UIEngine,
  type A2UIEngine,
  type UserAction
} from '@genui/a2ui-react-native'

// One engine per session: a later turn's updateComponents fence lands on the surface an earlier
// fence's host renders (the desktop's processor-registry mirror).
const engines = new Map<string, A2UIEngine>()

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
