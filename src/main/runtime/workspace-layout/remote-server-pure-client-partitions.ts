// Pure-client paired server partition freeze, cache-exclusion, and display-only last-seen state.

import {
  normalizeExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { PureClientDesktopOverlay } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  projectLastSeenWorkspaceSession,
  RemoteServerLastSeenStore
} from './remote-server-last-seen-store'

function runtimeEnvIdOf(hostId: string | null | undefined): string | null {
  const normalized = normalizeExecutionHostId(hostId)
  const parsed = normalized ? parseExecutionHostId(normalized) : null
  return parsed?.kind === 'runtime' ? parsed.environmentId : null
}

export class RemoteServerPureClientPartitions {
  private readonly lastSeen = new RemoteServerLastSeenStore()
  private readonly activePureEnvs = new Set<string>()
  private readonly handoverSettledEnvs = new Set<string>()
  private readonly verifiedNonPureEnvs = new Set<string>()
  private readonly exclusionListeners = new Set<(hostId: ExecutionHostId) => void>()

  initialize(profileDirectory: string): void {
    this.lastSeen.initialize(profileDirectory, (loadedEnvIds) => {
      for (const envId of loadedEnvIds) {
        if (!this.verifiedNonPureEnvs.has(envId)) {
          this.notifyExclusion(envId)
        }
      }
    })
  }

  ready(): Promise<void> {
    return this.lastSeen.ready()
  }

  onExclusionChanged(listener: (hostId: ExecutionHostId) => void): () => void {
    this.exclusionListeners.add(listener)
    return () => {
      this.exclusionListeners.delete(listener)
    }
  }

  onPureClientActivated(environmentId: string): void {
    const hadActive = this.activePureEnvs.has(environmentId)
    this.activePureEnvs.add(environmentId)
    const changed = this.verifiedNonPureEnvs.delete(environmentId)
    if (changed || !hadActive) {
      this.notifyExclusion(environmentId)
    }
  }

  /** Verified old/downgraded server or refused stream: lift freeze and drop display-only last-seen so legacy runtime:* works. */
  onPureClientDowngraded(environmentId: string): void {
    const wasExcluded =
      this.activePureEnvs.delete(environmentId) ||
      this.handoverSettledEnvs.has(environmentId) ||
      this.lastSeen.has(environmentId)
    this.verifiedNonPureEnvs.add(environmentId)
    this.handoverSettledEnvs.delete(environmentId)
    this.lastSeen.remove(environmentId)
    if (wasExcluded) {
      this.notifyExclusion(environmentId)
    }
  }

  onEnvironmentRemoved(environmentId: string): void {
    const wasExcluded =
      this.activePureEnvs.delete(environmentId) ||
      this.handoverSettledEnvs.delete(environmentId) ||
      this.lastSeen.has(environmentId)
    this.verifiedNonPureEnvs.delete(environmentId)
    this.lastSeen.remove(environmentId)
    if (wasExcluded) {
      this.notifyExclusion(environmentId)
    }
  }

  setHandoverSettled(
    environmentId: string,
    settled: boolean,
    liveSnapshot?: Readonly<Record<string, PublishedWorkspaceLayout>> | null
  ): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    if (settled) {
      if (this.verifiedNonPureEnvs.has(environmentId)) {
        return
      }
      const added = !this.handoverSettledEnvs.has(environmentId)
      this.handoverSettledEnvs.add(environmentId)
      if (liveSnapshot) {
        this.lastSeen.update(environmentId, liveSnapshot)
      }
      if (added) {
        this.notifyExclusion(environmentId)
      }
      return
    }
    if (this.handoverSettledEnvs.delete(environmentId)) {
      this.notifyExclusion(environmentId)
    }
  }

  noteCacheCommit(
    environmentId: string,
    cache:
      | {
          readonly hadLiveSnapshot: boolean
          snapshot(): { key: string; layout: PublishedWorkspaceLayout }[]
        }
      | undefined
  ): void {
    if (!cache?.hadLiveSnapshot) {
      return
    }
    this.noteStructuralCommit(
      environmentId,
      Object.fromEntries(cache.snapshot().map((entry) => [entry.key, entry.layout]))
    )
  }

  setHandoverSettledFromCache(
    environmentId: string,
    settled: boolean,
    cache:
      | {
          readonly hadLiveSnapshot: boolean
          snapshot(): { key: string; layout: PublishedWorkspaceLayout }[]
        }
      | undefined
  ): void {
    const snapshot =
      settled && cache?.hadLiveSnapshot
        ? Object.fromEntries(cache.snapshot().map((entry) => [entry.key, entry.layout]))
        : null
    this.setHandoverSettled(environmentId, settled, snapshot)
  }

  noteStructuralCommit(
    environmentId: string,
    snapshot: Readonly<Record<string, PublishedWorkspaceLayout>>
  ): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN || this.verifiedNonPureEnvs.has(environmentId)) {
      return
    }
    if (this.handoverSettledEnvs.has(environmentId) || this.lastSeen.has(environmentId)) {
      this.lastSeen.update(environmentId, snapshot)
    }
  }

  /** True once a pure-client paired server's handover settled (or offline with saved last-seen): runtime:<envId> is read-only. */
  isRuntimePartitionFrozen(hostId: string | null | undefined): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return false
    }
    const envId = runtimeEnvIdOf(hostId)
    if (!envId || this.verifiedNonPureEnvs.has(envId)) {
      return false
    }
    return this.handoverSettledEnvs.has(envId) || this.lastSeen.has(envId)
  }

  /** True when local main caches (WorkspaceLayoutProjection, TerminalSurfaceIndex) must ignore runtime:<envId>. */
  isPartitionExcludedFromLocalCaches(
    hostId: string | null | undefined,
    isPureClientEnv: (environmentId: string) => boolean
  ): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return false
    }
    const envId = runtimeEnvIdOf(hostId)
    if (!envId || this.verifiedNonPureEnvs.has(envId)) {
      return false
    }
    return isPureClientEnv(envId) || this.isRuntimePartitionFrozen(hostId)
  }

  updateDesktopOverlay(environmentId: string, overlay: PureClientDesktopOverlay): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN || this.verifiedNonPureEnvs.has(environmentId)) {
      return
    }
    if (this.handoverSettledEnvs.has(environmentId) || this.lastSeen.has(environmentId)) {
      this.lastSeen.updateDesktopOverlay(environmentId, overlay)
    }
  }

  /** Display-only WorkspaceSessionState for offline relaunch of a previously pure-client paired server. */
  readLastSeenSession(
    hostId: string | null | undefined,
    storedSession?: WorkspaceSessionState | null
  ): WorkspaceSessionState | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    const envId = runtimeEnvIdOf(hostId)
    if (!envId || this.verifiedNonPureEnvs.has(envId)) {
      return null
    }
    const workspaces = this.lastSeen.get(envId)
    return workspaces
      ? projectLastSeenWorkspaceSession(
          envId,
          workspaces,
          this.lastSeen.getDesktopOverlay(envId),
          storedSession
        )
      : null
  }

  hasLastSeen(environmentId: string): boolean {
    return !this.verifiedNonPureEnvs.has(environmentId) && this.lastSeen.has(environmentId)
  }

  listLastSeenHostIds(): ExecutionHostId[] {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return []
    }
    return this.lastSeen
      .listEnvironmentIds()
      .filter((envId) => !this.verifiedNonPureEnvs.has(envId))
      .map(toRuntimeExecutionHostId)
  }

  listFrozenEnvironmentIds(): string[] {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return []
    }
    const merged = new Set<string>([
      ...this.handoverSettledEnvs,
      ...this.lastSeen.listEnvironmentIds()
    ])
    return [...merged].filter((envId) => !this.verifiedNonPureEnvs.has(envId))
  }

  dispose(): void {
    this.lastSeen.dispose()
    this.exclusionListeners.clear()
  }

  private notifyExclusion(environmentId: string): void {
    const hostId = toRuntimeExecutionHostId(environmentId)
    for (const listener of this.exclusionListeners) {
      listener(hostId)
    }
  }
}
