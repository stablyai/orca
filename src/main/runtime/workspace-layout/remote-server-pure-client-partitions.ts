// Pure-client paired server partition freeze, cache-exclusion, and display-only last-seen state.

import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { PureClientDesktopOverlayPatch } from '#shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { RemoteServerDesktopOverlayStore } from './remote-server-desktop-overlay-store'
import { runtimeEnvIdOf } from './remote-server-overlay-drafts'
import {
  allLiveWindowsHaveSettled,
  applyCacheCommitToPartitionStores,
  DeferredDowngradeCoordinator,
  disposePartitionStores
} from './remote-server-pure-client-downgrade'
import {
  handBackOnDowngrade,
  readHandBack,
  removeOverlayTexts
} from './remote-server-downgrade-hand-back'
import { readLastSeenSessionOf } from './remote-server-last-seen-read'
import {
  RemoteServerLastSeenStore,
  type LastSeenProjectionResult
} from './remote-server-last-seen-store'
import { handBackRetiredTexts } from './remote-server-retired-texts'
import {
  snapshotMapFromRemoteCache,
  type PureClientPartitionsHooks,
  type ReadableRemoteLayoutCache,
  type RemoteLayoutStructuralDelta
} from './remote-server-layout-types'

export class RemoteServerPureClientPartitions {
  private readonly lastSeen = new RemoteServerLastSeenStore()
  readonly overlay = new RemoteServerDesktopOverlayStore(undefined, this.lastSeen.hasGroup)
  readonly activePureEnvs = new Set<string>()
  private readonly handoverSettledEnvs = new Set<string>()
  private readonly settledWindowsByEnv = new Map<string, Set<string>>()
  private readonly verifiedNonPureEnvs = new Set<string>()
  private readonly retired = new Set<string>()
  private readonly exclusionListeners = new Set<(hostId: ExecutionHostId) => void>()
  private readonly downgrades = new DeferredDowngradeCoordinator()
  private hooks: PureClientPartitionsHooks = {}

  initialize(profileDirectory: string, hooks?: PureClientPartitionsHooks): void {
    this.hooks = { ...hooks, savesToSession: (id) => this.verifiedNonPureEnvs.has(id) }
    this.lastSeen.initialize(profileDirectory, (loadedEnvIds) => {
      for (const envId of loadedEnvIds) {
        if (!this.verifiedNonPureEnvs.has(envId) && !this.downgrades.has(envId)) {
          this.notifyExclusion(envId)
        }
      }
    })
    this.overlay.initialize(profileDirectory, this.hooks)
    this.downgrades.beginLoad(
      Promise.all([this.lastSeen.ready(), this.overlay.ready()]),
      (envId, stillApplies) => {
        if (this.verifiedNonPureEnvs.has(envId)) {
          return
        }
        if (stillApplies()) {
          this.applyPureClientDowngrade(envId)
        } else if (this.lastSeen.has(envId)) {
          this.notifyExclusion(envId)
        }
      }
    )
  }

  ready = (): Promise<void> => this.downgrades.ready()

  onExclusionChanged(listener: (hostId: ExecutionHostId) => void): () => void {
    this.exclusionListeners.add(listener)
    return () => void this.exclusionListeners.delete(listener)
  }

  onPureClientActivated(environmentId: string): void {
    this.downgrades.delete(environmentId)
    const hadActive = this.activePureEnvs.has(environmentId)
    this.retired.delete(environmentId)
    this.activePureEnvs.add(environmentId)
    if (this.verifiedNonPureEnvs.delete(environmentId) || !hadActive) {
      this.notifyExclusion(environmentId)
    }
  }

  /** Verified old/downgraded server or refused stream: hand offline copy + overlay back before lifting freeze. */
  onPureClientDowngraded(environmentId: string, stillApplies?: () => boolean): void {
    if (this.verifiedNonPureEnvs.has(environmentId)) {
      return
    }
    this.downgrades.enqueueOrApply(
      environmentId,
      stillApplies,
      () => this.clearEnvironment(environmentId, null, 'all'),
      () => this.applyPureClientDowngrade(environmentId)
    )
  }

  cancelPendingDowngrades(environmentId?: string): void {
    for (const envId of this.downgrades.cancel(environmentId)) {
      if (this.lastSeen.has(envId) && !this.verifiedNonPureEnvs.has(envId)) {
        this.notifyExclusion(envId)
      }
    }
  }

  onEnvironmentRemoved = (environmentId: string, keeps?: 'texts' | 'all'): void => {
    this.retired.add(environmentId)
    this.downgrades.delete(environmentId, true)
    this.clearEnvironment(environmentId, false, keeps)
  }

  /** Disconnected by the user or paired anew: its tabs go, its unsaved texts stay. */
  onConnectionRetired = (environmentId: string): void =>
    this.onEnvironmentRemoved(environmentId, this.downgrades.isLoaded ? 'texts' : 'all')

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
        if (!this.isFrozenEnv(environmentId)) {
          this.hooks.onFreezeChanged?.(environmentId, false)
        }
      }
      return false
    }
    if (this.verifiedNonPureEnvs.has(environmentId)) {
      return false
    }
    const windows = this.settledWindowsByEnv.get(environmentId) ?? new Set<string>()
    windows.add(windowKey)
    this.settledWindowsByEnv.set(environmentId, windows)
    if (allLiveWindowsHaveSettled(windows, this.hooks.getLiveWindowKeys?.() ?? [], windowKey)) {
      this.promoteFrozen(environmentId, liveSnapshot, storedSession)
      return true
    }
    return this.handoverSettledEnvs.has(environmentId)
  }

  onWindowClosed(
    windowKey: string,
    cacheForEnv: (environmentId: string) => ReadableRemoteLayoutCache | undefined
  ): void {
    this.overlay.releaseClosedWindow(windowKey)
    for (const [envId, windows] of this.settledWindowsByEnv) {
      windows.delete(windowKey)
      if (
        !this.handoverSettledEnvs.has(envId) &&
        !this.verifiedNonPureEnvs.has(envId) &&
        allLiveWindowsHaveSettled(windows, this.hooks.getLiveWindowKeys?.() ?? [])
      ) {
        this.promoteFrozen(envId, snapshotMapFromRemoteCache(cacheForEnv(envId)))
      }
    }
  }

  private isKnownPureOrFrozen = (envId: string): boolean =>
    this.handoverSettledEnvs.has(envId) || this.lastSeen.has(envId)

  private isFrozenEnv = (envId: string): boolean =>
    !this.verifiedNonPureEnvs.has(envId) && this.isKnownPureOrFrozen(envId)

  private canTrack = (envId: string): boolean =>
    this.downgrades.isLoaded &&
    !this.verifiedNonPureEnvs.has(envId) &&
    this.isKnownPureOrFrozen(envId)

  noteCacheCommit(
    envId: string,
    cache: ReadableRemoteLayoutCache | undefined,
    delta?: RemoteLayoutStructuralDelta
  ): void {
    if (cache?.hadLiveSnapshot && this.canTrack(envId)) {
      applyCacheCommitToPartitionStores(this.lastSeen, this.overlay, envId, cache, delta)
    } else if (cache?.hadLiveSnapshot && !this.downgrades.isLoaded) {
      this.downgrades.deferCommit(envId, () => this.noteCacheCommit(envId, cache))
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

  readDesktopOverlay = (envId: string) => this.overlay.getMerged(envId)

  applyDesktopOverlayPatch(
    envId: string,
    windowKey: string,
    patch: PureClientDesktopOverlayPatch,
    heldOutside?: Parameters<RemoteServerDesktopOverlayStore['applyPatch']>[4]
  ): boolean {
    const known = this.activePureEnvs.has(envId) || this.isKnownPureOrFrozen(envId)
    if (this.verifiedNonPureEnvs.has(envId) || !known) {
      if (!this.overlay.inDesktopRun || !patch.draftsSet) {
        if (
          Object.keys(patch.draftsSet ?? {}).length ||
          patch.draftsRemove?.length ||
          patch.draftsEnded?.length ||
          Object.keys(patch.draftsRecovered ?? {}).length
        ) {
          throw new Error('Server is not accepting desktop edits')
        }
        return false
      }
      // A replacement backend can receive the window's own texts before any saved or live layout.
      if (
        this.verifiedNonPureEnvs.has(envId) ||
        this.retired.has(envId) ||
        Object.keys(patch).length !== 1 ||
        !Object.values(patch.draftsSet).every((file) => file.startedHere)
      ) {
        throw new Error('Server is not accepting desktop edits')
      }
    }
    if (this.isKnownPureOrFrozen(envId)) {
      this.ensureOverlayMigrated(envId)
    }
    const liveSet = new Set(this.hooks.getLiveWindowKeys?.() ?? [])
    const isLive = liveSet.size > 0 ? (key: string) => liveSet.has(key) : undefined
    return this.overlay.applyPatch(envId, windowKey, patch, isLive, heldOutside)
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
    const readSaved = () =>
      storedSession ?? this.hooks.readStoredSession?.(toRuntimeExecutionHostId(envId))
    return readLastSeenSessionOf(envId, this.lastSeen, this.overlay, readSaved, () =>
      this.ensureOverlayMigrated(envId, storedSession)
    )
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
    this.downgrades.dispose()
    disposePartitionStores([
      ['last-seen store', this.lastSeen],
      ['desktop overlay store', this.overlay]
    ])
    this.exclusionListeners.clear()
  }

  private applyPureClientDowngrade(environmentId: string): void {
    const { handBack, keepMissed } = readHandBack(this.overlay, environmentId, () =>
      this.readLastSeenSessionResult(toRuntimeExecutionHostId(environmentId))
    )
    const handedBack = handBackOnDowngrade(this.overlay, {
      environmentId,
      handBack,
      hasSaved: this.lastSeen.has(environmentId) || this.overlay.getMerged(environmentId) !== null,
      onHandBackToStore: this.hooks.onHandBackToStore
    })
    this.clearEnvironment(environmentId, true, handedBack ? 'nothing' : 'all')
    keepMissed()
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
    markVerifiedNonPure: boolean | null,
    keeps: 'nothing' | 'texts' | 'all' = 'nothing'
  ): void {
    const wasFrozen = this.isFrozenEnv(envId)
    const wasExcluded = this.activePureEnvs.delete(envId) || this.isKnownPureOrFrozen(envId)
    this.handoverSettledEnvs.delete(envId)
    this.settledWindowsByEnv.delete(envId)
    if (keeps !== 'all') {
      this.lastSeen.remove(envId)
    }
    if (keeps === 'texts') {
      handBackRetiredTexts(envId, this.overlay, this.hooks)
    } else if (keeps === 'nothing') {
      removeOverlayTexts(this.overlay, envId, markVerifiedNonPure === true)
    }
    if (markVerifiedNonPure === true) {
      this.verifiedNonPureEnvs.add(envId)
    } else if (markVerifiedNonPure === false) {
      this.verifiedNonPureEnvs.delete(envId)
    }
    if (wasExcluded) {
      this.notifyExclusion(envId)
    }
    if (wasFrozen && !this.isFrozenEnv(envId)) {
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
    // Defer overlay/last-seen writes until disk loads finish so early handover cannot wipe saved overlay pages.
    this.downgrades.whenLoaded(() => {
      if (!this.handoverSettledEnvs.has(envId) || this.verifiedNonPureEnvs.has(envId)) {
        return
      }
      this.ensureOverlayMigrated(envId, storedSession)
      // After the saved texts are in: one whose workspace this list leaves out is marked too.
      if (liveSnapshot) {
        this.overlay.noteListed(envId, this.lastSeen.update(envId, liveSnapshot))
      }
    })
    if (added) {
      this.notifyExclusion(envId)
      this.hooks.onFreezeChanged?.(envId, true)
    }
  }

  private notifyExclusion = (envId: string): void =>
    this.exclusionListeners.forEach((listener) => listener(toRuntimeExecutionHostId(envId)))
}
