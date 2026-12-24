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
  launchedRouteEndpoints.set(sessionId, endpoint ?? null)
}

export function retireSessionRouteEndpoint(sessionId: string): void {
  launchedRouteEndpoints.delete(sessionId)
}

export function sessionLaunchedRouteEndpoint(sessionId: string): string | null | undefined {
  return launchedRouteEndpoints.get(sessionId)
}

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
