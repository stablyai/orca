// Pure-client paired server partition freeze, cache-exclusion, and display-only last-seen state.

import {
  normalizeExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { PureClientDesktopOverlayPatch } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { RemoteServerDesktopOverlayStore } from './remote-server-desktop-overlay-store'
import {
  mergeDesktopOverlayIntoSession,
  projectLastSeenWorkspaceSessionResult,
  RemoteServerLastSeenStore,
  type LastSeenProjectionResult
} from './remote-server-last-seen-store'
import {
  snapshotMapFromRemoteCache,
  updatedEntriesFromRemoteCache,
  type PureClientPartitionsHooks,
  type ReadableRemoteLayoutCache,
  type RemoteLayoutStructuralDelta
} from './remote-server-layout-types'

export type { PureClientPartitionsHooks }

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
    if (this.verifiedNonPureEnvs.has(environmentId)) {
      return
    }
    const hostId = toRuntimeExecutionHostId(environmentId)
    const handBack = this.readLastSeenSessionResult(hostId)
    const hasSaved =
      this.lastSeen.has(environmentId) || this.overlay.getMerged(environmentId) !== null
    let handedBack = !hasSaved
    if (handBack?.incomplete) {
      console.warn(
        `[pure-client-partitions] skipping downgrade handback for ${environmentId}: last-seen projection is incomplete`
      )
    } else if (handBack && this.hooks.onHandBackToStore) {
      this.hooks.onHandBackToStore(hostId, handBack.session)
      handedBack = true
    }
    this.clearEnvironment(environmentId, true, !handedBack)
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
  ): boolean {
    if (!settled) {
      this.settledWindowsByEnv.get(environmentId)?.delete(windowKey)
      if (this.handoverSettledEnvs.delete(environmentId)) {
        this.notifyExclusion(environmentId)
        this.hooks.onFreezeChanged?.(environmentId, false)
      }
      return false
    }
    if (this.verifiedNonPureEnvs.has(environmentId)) {
      return false
    }
    const windows = this.settledWindowsByEnv.get(environmentId) ?? new Set<string>()
    windows.add(windowKey)
    this.settledWindowsByEnv.set(environmentId, windows)
    if (this.allLiveWindowsSettled(environmentId, windowKey)) {
      this.promoteFrozen(environmentId, liveSnapshot, storedSession)
      return true
    }
    return this.handoverSettledEnvs.has(environmentId)
  }

  onWindowClosed(
    windowKey: string,
    cacheForEnv: (environmentId: string) => ReadableRemoteLayoutCache | undefined
  ): void {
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

  private canTrack = (envId: string): boolean =>
    !this.verifiedNonPureEnvs.has(envId) && this.isKnownPureOrFrozen(envId)

  noteCacheCommit(
    envId: string,
    cache: ReadableRemoteLayoutCache | undefined,
    delta?: RemoteLayoutStructuralDelta
  ): void {
    if (!cache?.hadLiveSnapshot || !this.canTrack(envId)) {
      return
    }
    if (delta?.kind === 'delta') {
      this.lastSeen.updateWorkspacesDelta(
        envId,
        updatedEntriesFromRemoteCache(cache, delta.updatedKeys),
        delta.removedKeys
      )
      this.overlay.removeWorkspaces(envId, delta.removedKeys)
      return
    }
    const snapshot = snapshotMapFromRemoteCache(cache)
    if (snapshot) {
      this.overlay.removeWorkspaces(envId, this.lastSeen.update(envId, snapshot))
    }
  }

  private activeEnvId(hostId: string | null | undefined): string | null {
    const envId = runtimeEnvIdOf(hostId)
    return envId && !this.verifiedNonPureEnvs.has(envId) ? envId : null
  }

  isRuntimePartitionFrozen(hostId: string | null | undefined): boolean {
    const envId = this.activeEnvId(hostId)
    return Boolean(envId && this.isKnownPureOrFrozen(envId))
  }

  isPartitionExcludedFromLocalCaches(
    hostId: string | null | undefined,
    isPureClientEnv: (envId: string) => boolean
  ): boolean {
    const envId = this.activeEnvId(hostId)
    return Boolean(envId && (isPureClientEnv(envId) || this.isKnownPureOrFrozen(envId)))
  }

  applyDesktopOverlayPatch(
    envId: string,
    windowKey: string,
    patch: PureClientDesktopOverlayPatch
  ): boolean {
    if (
      this.verifiedNonPureEnvs.has(envId) ||
      (!this.activePureEnvs.has(envId) && !this.isKnownPureOrFrozen(envId))
    ) {
      return false
    }
    if (this.isKnownPureOrFrozen(envId)) {
      this.ensureOverlayMigrated(envId)
    }
    const liveKeys = this.hooks.getLiveWindowKeys?.() ?? []
    const liveSet = liveKeys.length > 0 ? new Set(liveKeys) : null
    const isLive = liveSet ? (key: string) => liveSet.has(key) : undefined
    return this.overlay.applyPatch(envId, windowKey, patch, isLive)
  }

  readLastSeenSession = (
    hostId: string | null | undefined,
    storedSession?: WorkspaceSessionState | null
  ): WorkspaceSessionState | null =>
    this.readLastSeenSessionResult(hostId, storedSession)?.session ?? null

  private readLastSeenSessionResult(
    hostId: string | null | undefined,
    storedSession?: WorkspaceSessionState | null
  ): LastSeenProjectionResult | null {
    const envId = this.activeEnvId(hostId)
    if (!envId) {
      return null
    }
    const workspaces = this.lastSeen.get(envId)
    if (!workspaces) {
      const overlay = this.overlay.getMerged(envId)
      const base = storedSession ?? this.hooks.readStoredSession?.(toRuntimeExecutionHostId(envId))
      return overlay && base
        ? { session: mergeDesktopOverlayIntoSession(envId, base, overlay), incomplete: false }
        : null
    }
    this.ensureOverlayMigrated(envId, storedSession)
    return projectLastSeenWorkspaceSessionResult(envId, workspaces, this.overlay.getMerged(envId))
  }

  listLastSeenHostIds = (): ExecutionHostId[] =>
    this.lastSeen
      .listEnvironmentIds()
      .filter((id) => !this.verifiedNonPureEnvs.has(id))
      .map(toRuntimeExecutionHostId)

  listFrozenEnvironmentIds = (): string[] =>
    [...new Set([...this.handoverSettledEnvs, ...this.lastSeen.listEnvironmentIds()])].filter(
      (id) => !this.verifiedNonPureEnvs.has(id)
    )

  dispose = (): void => {
    for (const [label, store] of [
      ['last-seen store', this.lastSeen],
      ['desktop overlay store', this.overlay]
    ] as const) {
      try {
        store.dispose()
      } catch (error) {
        console.warn(`[pure-client-partitions] failed to flush ${label} on dispose:`, error)
      }
    }
    this.exclusionListeners.clear()
  }

  private ensureOverlayMigrated(envId: string, stored?: WorkspaceSessionState | null): void {
    this.overlay.migrateFromStoredSession(envId, () =>
      stored !== undefined
        ? stored
        : this.hooks.readStoredSession?.(toRuntimeExecutionHostId(envId))
    )
  }

  private clearEnvironment(
    envId: string,
    markVerifiedNonPure: boolean,
    preserveSaved = false
  ): void {
    const wasFrozen = this.isKnownPureOrFrozen(envId)
    const wasExcluded = this.activePureEnvs.delete(envId) || wasFrozen
    this.handoverSettledEnvs.delete(envId)
    this.settledWindowsByEnv.delete(envId)
    if (markVerifiedNonPure) {
      this.verifiedNonPureEnvs.add(envId)
    } else {
      this.verifiedNonPureEnvs.delete(envId)
    }
    if (!preserveSaved) {
      this.lastSeen.remove(envId)
      this.overlay.remove(envId)
    }
    if (wasExcluded) {
      this.notifyExclusion(envId)
    }
    if (wasFrozen) {
      this.hooks.onFreezeChanged?.(envId, false)
    }
  }

  private promoteFrozen(
    envId: string,
    liveSnapshot?: Readonly<Record<string, PublishedWorkspaceLayout>> | null,
    storedSession?: WorkspaceSessionState | null
  ): void {
    const added = !this.handoverSettledEnvs.has(envId)
    this.handoverSettledEnvs.add(envId)
    if (liveSnapshot) {
      this.overlay.removeWorkspaces(envId, this.lastSeen.update(envId, liveSnapshot))
    }
    this.ensureOverlayMigrated(envId, storedSession)
    if (added) {
      this.notifyExclusion(envId)
      this.hooks.onFreezeChanged?.(envId, true)
    }
  }

  private allLiveWindowsSettled(envId: string, reportingWindowKey?: string): boolean {
    const settled = this.settledWindowsByEnv.get(envId)
    const live = this.hooks.getLiveWindowKeys?.() ?? []
    if (!settled || settled.size === 0) {
      return false
    }
    return live.length === 0
      ? Boolean(reportingWindowKey ? settled.has(reportingWindowKey) : settled.size > 0)
      : live.every((key) => settled.has(key))
  }

  private notifyExclusion(envId: string): void {
    const hostId = toRuntimeExecutionHostId(envId)
    for (const listener of this.exclusionListeners) {
      listener(hostId)
    }
  }
}
