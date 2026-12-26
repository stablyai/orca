import type { TerminalIdentitySource } from '../terminal/identity/terminal-identity-source'
import type { RuntimeLeafRecord } from '../terminal/records/runtime-terminal-state-records'
import type { MainSurfacePublisher } from '../terminal/surface/main-terminal-surface-publisher'
import type { SessionTabsInventoryPublication } from '../session-tabs/inventory/session-tabs-inventory-publication'
import type { MobileSessionSnapshotsByWorktree } from '../session-tabs/publication/mobile-session-snapshots-by-worktree'
import type { SessionTitlePublishers } from '../session-tabs/publication/session-title-publisher'
import type { AcceptedRendererMobileSnapshot } from '../session-tabs/restoration/mobile-session-sync-tracker'
import type { WindowStatusReplicaPool } from './window-status-replica-pool'
import type { WindowGraphAuthority } from './window-graph-authority'
import type { DesktopSessionFocusRuntime } from './desktop-session-focus-runtime'

/** Terminal handles and panes, which a renderer's graph lends and takes back. */
export type WindowGraphTerminals = {
  readonly identity: TerminalIdentitySource
  adoptPreAllocatedHandle(leaf: RuntimeLeafRecord): void
  reconcileIncarnationHandles(): void
  invalidateIncarnationHandle(ptyId: string): void
  rememberDetachedLeaves(): void
  refreshWritable(): void
  clearLeafIndex(): void
  clearIncarnationHandles(): void
  rejectRendererWaiters(): void
  setSideEffectConsumerAvailable(available: boolean): void
}

/** The tab lists clients hold, which must hear when a graph comes or goes. */
export type WindowGraphTabLists = {
  readonly inventory: SessionTabsInventoryPublication
  readonly snapshots: MobileSessionSnapshotsByWorktree
  readonly acceptedRendererSnapshots: Map<string, AcceptedRendererMobileSnapshot>
  readonly titles: Pick<SessionTitlePublishers, 'capture' | 'republishChanges'>
  republish(worktreeId: string): void
  scheduleChanged(worktreeId: string): void
  releaseSenderHistoryIfUnobserved(): void
}

export type WindowGraphLifecycleHost = {
  readonly authority: WindowGraphAuthority
  readonly terminals: WindowGraphTerminals
  readonly tabLists: WindowGraphTabLists
  statusReplicas(): WindowStatusReplicaPool
  startedSurfaces(): MainSurfacePublisher | null
  saveWindowlessTerminals(): void
  graphReady(wasReady: boolean): void
  reloadCancelled(wasReady: boolean, restored: boolean): void
  readonly focus: Pick<DesktopSessionFocusRuntime, 'notify' | 'afterChange'>
}
