import type {
  AgentModelRouteSettings,
  AgentModelRoutes
} from '../../../shared/agent-launch/model-routes/agent-model-routes'
import { createAgentModelRouteLiveSync } from './agent-model-route-live-sync'

type RouteStore = {
  getSettings(): AgentModelRouteSettings
  updateSettings(updates: { agentModelRoutes: AgentModelRoutes }): unknown
}

let sync: ReturnType<typeof createAgentModelRouteLiveSync> | null = null
let settingsRef: (() => AgentModelRouteSettings) | null = null

/** Desktop startup binds the settings store the live route list is saved into. */
export function bindAgentModelRouteStore(store: RouteStore): void {
  settingsRef = () => store.getSettings()
  sync = createAgentModelRouteLiveSync({
    settings: settingsRef,
    saveRoutes: (agentModelRoutes) => store.updateSettings({ agentModelRoutes })
  })
  void sync.liveModels()
}

export function agentModelRouteSettings(): AgentModelRouteSettings | undefined {
  return settingsRef?.()
}

export function agentModelRouteLiveSync() {
  return sync
}
