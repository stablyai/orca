import type {
  AgentModelRouteSettings,
  AgentModelRoutes
} from '../../../shared/agent-launch/model-routes/agent-model-routes'
import { createAgentModelRouteLiveSync } from './agent-model-route-live-sync'

type RouteStore = {
  getSettings(): AgentModelRouteSettings
  updateSettings(
    updates: { agentModelRoutes: AgentModelRoutes },
    options?: { notifyListeners?: boolean }
  ): unknown
  onSettingsChanged?(listener: (updates: Partial<AgentModelRouteSettings>) => void): () => void
}

let sync: ReturnType<typeof createAgentModelRouteLiveSync> | null = null
let settingsRef: (() => AgentModelRouteSettings) | null = null
const MAX_TRACKED_SESSIONS = 2000
const launchedRouteEndpoints = new Map<string, string | null>()
const pendingRouteEndpoints = new Map<string, string | null>()

export function stageSessionRouteEndpoint(spawnToken: string, endpoint: string | undefined): void {
  pendingRouteEndpoints.set(spawnToken, endpoint ?? null)
}

export function takeSessionRouteEndpoint(spawnToken: string): string | null | undefined {
  const endpoint = pendingRouteEndpoints.get(spawnToken)
  pendingRouteEndpoints.delete(spawnToken)
  return endpoint
}

/** Records the route endpoint a session launched on (null = unrouted) so mid-chat route removals cannot bypass route isolation. */
export function recordSessionRouteEndpoint(sessionId: string, endpoint: string | undefined): void {
  if (!sessionId) {
    return
  }
  if (launchedRouteEndpoints.has(sessionId)) {
    launchedRouteEndpoints.delete(sessionId)
  } else if (launchedRouteEndpoints.size >= MAX_TRACKED_SESSIONS) {
    const oldest = launchedRouteEndpoints.keys().next().value
    if (oldest !== undefined) {
      launchedRouteEndpoints.delete(oldest)
    }
  }
  launchedRouteEndpoints.set(sessionId, endpoint ?? null)
}

export function sessionLaunchedRouteEndpoint(sessionId: string): string | null | undefined {
  return launchedRouteEndpoints.get(sessionId)
}

/** Binds the settings store the live route list is saved into; returns a cleanup that unbinds it. */
export function bindAgentModelRouteStore(store: RouteStore): () => void {
  let active = true
  const readSettings = (): AgentModelRouteSettings => (active ? store.getSettings() : {})
  const boundSync = createAgentModelRouteLiveSync({
    settings: readSettings,
    saveRoutes: (agentModelRoutes) => {
      if (active) {
        store.updateSettings({ agentModelRoutes }, { notifyListeners: true })
      }
    }
  })
  settingsRef = readSettings
  sync = boundSync
  const unsubscribe = store.onSettingsChanged?.((updates) => {
    if (active && 'agentModelRouteSources' in updates) {
      void boundSync.refresh()
    }
  })
  void boundSync.liveModels()
  return () => {
    active = false
    unsubscribe?.()
    if (sync === boundSync) {
      sync = null
    }
    if (settingsRef === readSettings) {
      settingsRef = null
    }
  }
}

export function agentModelRouteSettings(): AgentModelRouteSettings | undefined {
  return settingsRef?.()
}

export function agentModelRouteLiveSync() {
  return sync
}
