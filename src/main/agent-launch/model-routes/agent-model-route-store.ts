import type {
  AgentModelRouteSettings,
  AgentModelRoutes
} from '../../../shared/agent-launch/model-routes/agent-model-routes'
import { createAgentModelRouteLiveSync } from './agent-model-route-live-sync'

type RouteStore = {
  getSettings(): AgentModelRouteSettings
  updateSettings(updates: { agentModelRoutes: AgentModelRoutes }): unknown
  onSettingsChanged?(listener: (updates: Partial<AgentModelRouteSettings>) => void): () => void
}

let sync: ReturnType<typeof createAgentModelRouteLiveSync> | null = null
let settingsRef: (() => AgentModelRouteSettings) | null = null

/** Binds the settings store the live route list is saved into; returns a cleanup that unbinds it. */
export function bindAgentModelRouteStore(store: RouteStore): () => void {
  let active = true
  const readSettings = (): AgentModelRouteSettings => (active ? store.getSettings() : {})
  const boundSync = createAgentModelRouteLiveSync({
    settings: readSettings,
    saveRoutes: (agentModelRoutes) => {
      if (active) {
        store.updateSettings({ agentModelRoutes })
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
