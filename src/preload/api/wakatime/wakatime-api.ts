import type {
  WakaTimeActivityEvent,
  WakaTimeHealthCheckResult,
  WakaTimeOpenProject,
  WakaTimeStatusSnapshot
} from '../../../shared/wakatime/wakatime-types'

export type WakaTimeApi = {
  getStatus: () => Promise<WakaTimeStatusSnapshot | null>
  recordActivity: (event: WakaTimeActivityEvent) => void
  syncOpenProjects: (projects: WakaTimeOpenProject[]) => void
  setRemoteOwnedHosts: (environmentIds: string[]) => void
  flush: () => Promise<WakaTimeStatusSnapshot | null>
  togglePause: () => Promise<WakaTimeStatusSnapshot | null>
  setApiKey: (apiKey: string) => Promise<WakaTimeStatusSnapshot | null>
  clearApiKey: () => Promise<WakaTimeStatusSnapshot | null>
  setOAuthToken: (token: string) => Promise<WakaTimeStatusSnapshot | null>
  clearOAuthToken: () => Promise<WakaTimeStatusSnapshot | null>
  installCli: () => Promise<WakaTimeStatusSnapshot | null>
  refreshToday: () => Promise<WakaTimeStatusSnapshot | null>
  healthCheck: () => Promise<WakaTimeHealthCheckResult>
  onStatusChanged: (callback: (snapshot: WakaTimeStatusSnapshot) => void) => () => void
}
