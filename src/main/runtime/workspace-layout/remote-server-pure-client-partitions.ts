// Pure-client paired server partition freeze, cache-exclusion, and display-only last-seen state.

import {
  normalizeExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { PureClientDesktopOverlayPatch } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { RemoteServerDesktopOverlayStore } from './remote-server-desktop-overlay-store'
import {
  projectLastSeenWorkspaceSession,
  RemoteServerLastSeenStore
} from './remote-server-last-seen-store'
import {
  snapshotMapFromRemoteCache,
  updatedEntriesFromRemoteCache,
  type ReadableRemoteLayoutCache,
  type RemoteLayoutStructuralDelta
} from './remote-server-layout-types'

export type PureClientPartitionsHooks = {
  readonly getLiveWindowKeys?: () => readonly string[]
  readonly readStoredSession?: (hostId: ExecutionHostId) => WorkspaceSessionState | null
  readonly onHandBackToStore?: (hostId: ExecutionHostId, session: WorkspaceSessionState) => void
}

const runtimeEnvIdOf = (hostId: string | null | undefined): string | null => {
  const parsed = parseExecutionHostId(normalizeExecutionHostId(hostId) ?? '')
  return parsed?.kind === 'runtime' ? parsed.environmentId : null
}

export class RemoteServerPureClientPartitions {
  private readonly lastSeen = new RemoteServerLastSeenStore()
  private readonly overlay = new RemoteServerDesktopOverlayStore()
  private readonly activePureEnvs = new Set<string>()
  private readonly handoverSettledEnvs = new Set<string>()
  private readonly settledWindowsByEnv = new Map<string, Set<string>>()
  private readonly verifiedNonPureEnvs = new Set<string>()
  private readonly exclusionListeners = new Set<(hostId: ExecutionHostId) => void>()
  private hooks: PureClientPartitionsHooks = {}

  initialize(profileDirectory: string, hooks?: PureClientPartitionsHooks): void {
    this.hooks = hooks ?? {}
    this.lastSeen.initialize(profileDirectory, (loadedEnvIds) => {
      for (const envId of loadedEnvIds) {
        if (!this.verifiedNonPureEnvs.has(envId)) {
          this.notifyExclusion(envId)
        }
      }
    })
    this.overlay.initialize(profileDirectory)
  }

  configureHooks = (hooks: PureClientPartitionsHooks): void => {
    this.hooks = hooks
  }

  ready = async (): Promise<void> => {
    await Promise.all([this.lastSeen.ready(), this.overlay.ready()])
  }

  onExclusionChanged(listener: (hostId: ExecutionHostId) => void): () => void {
    this.exclusionListeners.add(listener)
    return () => void this.exclusionListeners.delete(listener)
  }

  onPureClientActivated(environmentId: string): void {
    const hadActive = this.activePureEnvs.has(environmentId)
    this.activePureEnvs.add(environmentId)
    if (this.verifiedNonPureEnvs.delete(environmentId) || !hadActive) {
      this.notifyExclusion(environmentId)
    }
  }

  /** Verified old/downgraded server or refused stream: hand offline copy + overlay back before lifting freeze (S6). */
  onPureClientDowngraded(environmentId: string): void {
    const hostId = toRuntimeExecutionHostId(environmentId)
    if (ORCA_LAYOUT_OWNER_IS_MAIN && !this.verifiedNonPureEnvs.has(environmentId)) {
      const handBack = this.readLastSeenSession(hostId)
      if (handBack) {
        this.hooks.onHandBackToStore?.(hostId, handBack)
      }
    }
    this.clearEnvironment(environmentId, true)
  }

  onEnvironmentRemoved = (environmentId: string): void => {
    this.clearEnvironment(environmentId, false)
  }

  setHandoverSettled(
    environmentId: string,
    settled: boolean,
    liveSnapshot?: Readonly<Record<string, PublishedWorkspaceLayout>> | null,
    storedSession?: WorkspaceSessionState | null,
    windowKey = MAIN_WINDOW_KEY
  ): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    if (!settled) {
      this.settledWindowsByEnv.get(environmentId)?.delete(windowKey)
      if (this.handoverSettledEnvs.delete(environmentId)) {
        this.notifyExclusion(environmentId)
      }
      return
    }
    if (this.verifiedNonPureEnvs.has(environmentId)) {
      return
    }
    const windows = this.settledWindowsByEnv.get(environmentId) ?? new Set<string>()
    windows.add(windowKey)
    this.settledWindowsByEnv.set(environmentId, windows)
    if (this.allLiveWindowsSettled(environmentId, windowKey)) {
      this.promoteFrozen(environmentId, liveSnapshot, storedSession)
    }
  }

  onWindowClosed(
    windowKey: string,
    cacheForEnv: (environmentId: string) => ReadableRemoteLayoutCache | undefined
  ): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    for (const [envId, windows] of this.settledWindowsByEnv) {
      windows.delete(windowKey)
      if (
        !this.handoverSettledEnvs.has(envId) &&
        !this.verifiedNonPureEnvs.has(envId) &&
        windows.size > 0 &&
        this.allLiveWindowsSettled(envId)
      ) {
        this.promoteFrozen(envId, snapshotMapFromRemoteCache(cacheForEnv(envId)))
      }
    }
  }

  private isKnownPureOrFrozen = (envId: string): boolean =>
    this.handoverSettledEnvs.has(envId) || this.lastSeen.has(envId)

  noteCacheCommit(
    envId: string,
    cache: ReadableRemoteLayoutCache | undefined,
    delta?: RemoteLayoutStructuralDelta
  ): void {
    if (
      !ORCA_LAYOUT_OWNER_IS_MAIN ||
      !cache?.hadLiveSnapshot ||
      this.verifiedNonPureEnvs.has(envId) ||
      !this.isKnownPureOrFrozen(envId)
    ) {
      return
    }
    if (delta?.kind === 'delta') {
      this.lastSeen.updateWorkspacesDelta(
        envId,
        updatedEntriesFromRemoteCache(cache, delta.updatedKeys),
        delta.removedKeys
      )
      return
    }
    const snapshot = snapshotMapFromRemoteCache(cache)
    if (snapshot) {
      this.lastSeen.update(envId, snapshot)
    }
  }

  noteStructuralCommit(
    envId: string,
    snapshot: Readonly<Record<string, PublishedWorkspaceLayout>>
  ): void {
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      !this.verifiedNonPureEnvs.has(envId) &&
      this.isKnownPureOrFrozen(envId)
    ) {
      this.lastSeen.update(envId, snapshot)
    }
  }

  isRuntimePartitionFrozen(hostId: string | null | undefined): boolean {
    const envId = ORCA_LAYOUT_OWNER_IS_MAIN ? runtimeEnvIdOf(hostId) : null
    return Boolean(envId && !this.verifiedNonPureEnvs.has(envId) && this.isKnownPureOrFrozen(envId))
  }

  isPartitionExcludedFromLocalCaches(
    hostId: string | null | undefined,
    isPureClientEnv: (envId: string) => boolean
  ): boolean {
    const envId = ORCA_LAYOUT_OWNER_IS_MAIN ? runtimeEnvIdOf(hostId) : null
    return Boolean(
      envId &&
      !this.verifiedNonPureEnvs.has(envId) &&
      (isPureClientEnv(envId) || this.isKnownPureOrFrozen(envId))
    )
  }

  applyDesktopOverlayPatch(
    envId: string,
    windowKey: string,
    patch: PureClientDesktopOverlayPatch
  ): boolean {
    if (
      !ORCA_LAYOUT_OWNER_IS_MAIN ||
      this.verifiedNonPureEnvs.has(envId) ||
      (!this.activePureEnvs.has(envId) && !this.isKnownPureOrFrozen(envId))
    ) {
      return false
    }
    const liveKeys = this.hooks.getLiveWindowKeys?.() ?? []
    const liveSet = liveKeys.length > 0 ? new Set(liveKeys) : null
    return this.overlay.applyPatch(
      envId,
      windowKey,
      patch,
      liveSet ? (key) => liveSet.has(key) : undefined
    )
  }

  readLastSeenSession(
    hostId: string | null | undefined,
    storedSession?: WorkspaceSessionState | null
  ): WorkspaceSessionState | null {
    const envId = ORCA_LAYOUT_OWNER_IS_MAIN ? runtimeEnvIdOf(hostId) : null
    const workspaces =
      envId && !this.verifiedNonPureEnvs.has(envId) ? this.lastSeen.get(envId) : null
    if (!envId || !workspaces) {
      return null
    }
    this.ensureOverlayMigrated(envId, storedSession)
    return projectLastSeenWorkspaceSession(envId, workspaces, this.overlay.getMerged(envId))
  }

  hasLastSeen = (envId: string): boolean =>
    !this.verifiedNonPureEnvs.has(envId) && this.lastSeen.has(envId)

  listLastSeenHostIds = (): ExecutionHostId[] =>
    ORCA_LAYOUT_OWNER_IS_MAIN
      ? this.lastSeen
          .listEnvironmentIds()
          .filter((id) => !this.verifiedNonPureEnvs.has(id))
          .map(toRuntimeExecutionHostId)
      : []

  listFrozenEnvironmentIds = (): string[] =>
    ORCA_LAYOUT_OWNER_IS_MAIN
      ? [...new Set([...this.handoverSettledEnvs, ...this.lastSeen.listEnvironmentIds()])].filter(
          (id) => !this.verifiedNonPureEnvs.has(id)
        )
      : []

  dispose = (): void => {
    this.lastSeen.dispose()
    this.overlay.dispose()
    this.exclusionListeners.clear()
  }

  private ensureOverlayMigrated(envId: string, storedSession?: WorkspaceSessionState | null): void {
    if (this.overlay.isInitialized(envId)) {
      return
    }
    const source =
      storedSession !== undefined
        ? storedSession
        : this.hooks.readStoredSession?.(toRuntimeExecutionHostId(envId))
    this.overlay.migrateFromStoredSession(envId, source)
  }

  private clearEnvironment(environmentId: string, markVerifiedNonPure: boolean): void {
    const wasExcluded =
      this.activePureEnvs.delete(environmentId) ||
      this.handoverSettledEnvs.delete(environmentId) ||
      this.lastSeen.has(environmentId)
    this.settledWindowsByEnv.delete(environmentId)
    if (markVerifiedNonPure) {
      this.verifiedNonPureEnvs.add(environmentId)
    } else {
      this.verifiedNonPureEnvs.delete(environmentId)
    }
    this.lastSeen.remove(environmentId)
    this.overlay.remove(environmentId)
    if (wasExcluded) {
      this.notifyExclusion(environmentId)
    }
  }

  private promoteFrozen(
    environmentId: string,
    liveSnapshot?: Readonly<Record<string, PublishedWorkspaceLayout>> | null,
    storedSession?: WorkspaceSessionState | null
  ): void {
    const added = !this.handoverSettledEnvs.has(environmentId)
    this.handoverSettledEnvs.add(environmentId)
    if (liveSnapshot) {
      this.lastSeen.update(environmentId, liveSnapshot)
    }
    this.ensureOverlayMigrated(environmentId, storedSession)
    if (added) {
      this.notifyExclusion(environmentId)
    }
  }

  private allLiveWindowsSettled(environmentId: string, reportingWindowKey?: string): boolean {
    const settled = this.settledWindowsByEnv.get(environmentId)
    if (!settled || settled.size === 0) {
      return false
    }
    const live = this.hooks.getLiveWindowKeys?.() ?? []
    return live.length === 0
      ? reportingWindowKey
        ? settled.has(reportingWindowKey)
        : settled.size > 0
      : live.every((key) => settled.has(key))
  }

  private notifyExclusion(environmentId: string): void {
    const hostId = toRuntimeExecutionHostId(environmentId)
    for (const listener of this.exclusionListeners) {
      listener(hostId)
    }
  }
}
