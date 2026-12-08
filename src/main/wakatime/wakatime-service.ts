import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { Store } from '../persistence/loading-store/store'
import {
  getDefaultWakaTimeSettings,
  normalizeWakaTimeSettings,
  type WakaTimeActivityEvent,
  type WakaTimeHealthCheckResult,
  type WakaTimeOpenProject,
  type WakaTimeSettings,
  type WakaTimeStatusSnapshot,
  type WakaTimeTodaySummary
} from '../../shared/wakatime/wakatime-types'
import {
  clearWakaTimeApiKey,
  clearWakaTimeOAuthToken,
  saveWakaTimeApiKey,
  saveWakaTimeOAuthToken
} from './wakatime-api-key-store'
import { WakaTimeAgentWorkTracker } from './wakatime-agent-work-tracker'
import { WakaTimeHeartbeatEngine } from './wakatime-heartbeat-engine'
import { resolveSelectedRelayProjects } from './wakatime-relay-project-resolver'
import { WakaTimeRelayScheduler } from './wakatime-relay-scheduler'

const STATUS_BROADCAST_DEBOUNCE_MS = 150

export type WakaTimeServiceStore = Pick<Store, 'getSettings' | 'getRepos' | 'getFolderWorkspaces'> &
  Partial<Pick<Store, 'getProjects' | 'getProjectGroups'>>
type WakaTimeStatusListener = (snapshot: WakaTimeStatusSnapshot) => void

class WakaTimeService {
  private store: WakaTimeServiceStore | null = null
  private engine: WakaTimeHeartbeatEngine | null = null
  private agentTracker: WakaTimeAgentWorkTracker | null = null
  private relayScheduler: WakaTimeRelayScheduler | null = null
  private broadcastTimer: ReturnType<typeof setTimeout> | null = null
  private currentSettings: WakaTimeSettings = getDefaultWakaTimeSettings()
  private readonly statusListeners = new Set<WakaTimeStatusListener>()
  private remoteOwnedHosts = new Set<string>()
  private readonly openProjectsBySource = new Map<string, readonly WakaTimeOpenProject[]>()

  public initialize(store: WakaTimeServiceStore): void {
    this.store = store
    if (this.engine) {
      this.reconcileSettings(store.getSettings().wakatime)
      return
    }
    const settings = normalizeWakaTimeSettings(
      store.getSettings().wakatime,
      getDefaultWakaTimeSettings()
    )
    this.currentSettings = settings
    this.engine = new WakaTimeHeartbeatEngine({
      appVersion: getAppEnvironment().getVersion(),
      settings,
      onStatusChanged: () => this.scheduleBroadcast()
    })
    this.agentTracker = new WakaTimeAgentWorkTracker({
      store,
      getKeepaliveIntervalMs: () => this.currentSettings.heartbeatIntervalSeconds * 1000,
      isRemoteHostOwned: (environmentId) => this.remoteOwnedHosts.has(environmentId),
      onEmitActivity: (event) => this.engine?.recordActivity(event),
      onAiTurnCompleted: (project, projectFolder) =>
        this.engine?.scheduleAiHeartbeatSync(project, projectFolder),
      onActiveCountChanged: () => this.scheduleBroadcast()
    })
    this.relayScheduler = new WakaTimeRelayScheduler((event) => this.engine?.recordActivity(event))
    this.agentTracker.start()
    // Start relay after credentials load so the first startup heartbeat is not dropped as skipped_no_key.
    void this.engine.initialize().then(() => {
      if (this.relayScheduler) {
        this.syncRelayState()
        this.scheduleBroadcast()
      }
    })
  }

  public reconcileSettings(raw: Partial<WakaTimeSettings> | undefined): void {
    if (!this.engine) {
      return
    }
    const normalized = normalizeWakaTimeSettings(raw, getDefaultWakaTimeSettings())
    this.currentSettings = normalized
    this.engine.updateSettings(normalized)
    this.syncRelayState()
  }

  public syncOpenProjects(projects: readonly WakaTimeOpenProject[], sourceKey = 'default'): void {
    if (projects.length === 0) {
      this.openProjectsBySource.delete(sourceKey)
    } else {
      this.openProjectsBySource.set(sourceKey, [...projects])
    }
    this.recomputeRelayOpenProjects()
  }

  public removeOpenProjectsSource(sourceKey: string): void {
    if (!this.openProjectsBySource.delete(sourceKey)) {
      return
    }
    this.recomputeRelayOpenProjects()
  }

  private recomputeRelayOpenProjects(): void {
    const deduped = new Map<string, WakaTimeOpenProject>()
    for (const list of this.openProjectsBySource.values()) {
      for (const item of list) {
        const hostKey = item.hostId ?? (item.isRemote ? 'remote' : 'local')
        const key = `${hostKey}::${item.projectFolder}`
        if (!deduped.has(key)) {
          deduped.set(key, item)
        }
      }
    }
    this.relayScheduler?.setOpenProjects([...deduped.values()])
    if (this.currentSettings.relayTargetMode === 'selected') {
      this.relayScheduler?.setSelectedProjects(this.getSelectedRelayProjects())
    }
    this.scheduleBroadcast()
  }

  private getSelectedRelayProjects(): WakaTimeOpenProject[] {
    return resolveSelectedRelayProjects({
      names: this.currentSettings.relayProjects,
      store: this.store,
      openProjectsBySource: this.openProjectsBySource,
      remoteOwnedHosts: this.remoteOwnedHosts
    })
  }

  public setRemoteOwnedHosts(environmentIds: readonly string[]): void {
    this.remoteOwnedHosts = new Set(environmentIds)
    this.agentTracker?.reconcileRemoteOwnership()
    if (this.currentSettings.relayTargetMode === 'selected') {
      this.relayScheduler?.setSelectedProjects(this.getSelectedRelayProjects())
    }
  }

  public recordActivity(event: WakaTimeActivityEvent): void {
    this.engine?.recordActivity(event)
  }

  public notifyAiActivity(project?: string, projectFolder?: string): void {
    this.engine?.scheduleAiHeartbeatSync(project, projectFolder)
  }

  public async flush(): Promise<WakaTimeStatusSnapshot | null> {
    if (!this.engine) {
      return null
    }
    await this.engine.flush()
    return this.getStatus()
  }

  public togglePause(): WakaTimeStatusSnapshot | null {
    if (!this.engine) {
      return null
    }
    this.engine.togglePause()
    this.syncRelayState()
    return this.getStatus()
  }

  public async setApiKey(apiKey: string): Promise<WakaTimeStatusSnapshot | null> {
    await saveWakaTimeApiKey(apiKey)
    if (!this.engine) {
      return null
    }
    await this.engine.refreshCredentials()
    void this.engine.ensureCliReady().then((cli) => {
      if (cli) {
        void this.engine?.refreshToday(true)
      }
    })
    return this.getStatus()
  }

  public async clearApiKey(): Promise<WakaTimeStatusSnapshot | null> {
    await clearWakaTimeApiKey()
    if (!this.engine) {
      return null
    }
    await this.engine.refreshCredentials()
    return this.getStatus()
  }

  public async setOAuthToken(token: string): Promise<WakaTimeStatusSnapshot | null> {
    await saveWakaTimeOAuthToken(token)
    if (!this.engine) {
      return null
    }
    await this.engine.refreshCredentials()
    await this.engine.refreshToday(true)
    return this.getStatus()
  }

  public async clearOAuthToken(): Promise<WakaTimeStatusSnapshot | null> {
    await clearWakaTimeOAuthToken()
    if (!this.engine) {
      return null
    }
    await this.engine.refreshCredentials()
    return this.getStatus()
  }

  public async installCli(): Promise<WakaTimeStatusSnapshot | null> {
    if (!this.engine) {
      return null
    }
    await this.engine.ensureCliReady(true)
    return this.getStatus()
  }

  public async refreshToday(force = true): Promise<WakaTimeTodaySummary | null> {
    if (!this.engine) {
      return null
    }
    return this.engine.refreshToday(force)
  }

  public async runHealthCheck(): Promise<WakaTimeHealthCheckResult> {
    if (!this.engine) {
      return {
        checkedAt: Date.now(),
        ok: false,
        items: [
          {
            id: 'service',
            label: 'WakaTime service',
            status: 'error',
            detail: 'Service not initialized'
          }
        ]
      }
    }
    return this.engine.runHealthCheck()
  }

  public getStatus(): WakaTimeStatusSnapshot | null {
    const snapshot = this.engine?.getSnapshot()
    if (!snapshot) {
      return null
    }
    return {
      ...snapshot,
      activeAgentCount: this.agentTracker?.activeCount ?? 0,
      relayActive: this.relayScheduler?.isActive ?? false,
      relayTargetMode: this.currentSettings.relayTargetMode,
      relayProjects: this.relayScheduler?.relayProjectNames ?? [],
      openProjectCount: this.relayScheduler?.openProjectCount ?? 0
    }
  }

  public subscribeStatus(listener: WakaTimeStatusListener): () => void {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  public async dispose(): Promise<void> {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer)
      this.broadcastTimer = null
    }
    this.statusListeners.clear()
    this.openProjectsBySource.clear()
    this.store = null
    this.relayScheduler?.dispose()
    this.relayScheduler = null
    this.agentTracker?.dispose()
    this.agentTracker = null
    if (this.engine) {
      await this.engine.dispose()
    }
  }

  private syncRelayState(): void {
    const paused = this.engine?.getSnapshot().paused ?? false
    this.relayScheduler?.configure({
      active: this.currentSettings.enabled && !paused && this.currentSettings.relayModeEnabled,
      intervalSeconds: this.currentSettings.relayIntervalSeconds,
      intervalMaxSeconds: this.currentSettings.relayIntervalMaxSeconds,
      targetMode: this.currentSettings.relayTargetMode,
      selectedProjects:
        this.currentSettings.relayTargetMode === 'selected' ? this.getSelectedRelayProjects() : [],
      primaryProjects: this.currentSettings.relayPrimaryProjects
    })
  }

  private scheduleBroadcast(): void {
    if (this.broadcastTimer) {
      return
    }
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null
      const snapshot = this.getStatus()
      if (!snapshot) {
        return
      }
      for (const listener of this.statusListeners) {
        try {
          listener(snapshot)
        } catch (error) {
          console.warn('[wakatime] status listener error:', error)
        }
      }
    }, STATUS_BROADCAST_DEBOUNCE_MS)
  }
}

export const wakatimeService = new WakaTimeService()
