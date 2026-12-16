// Host contract and activity-delta types for incremental window-graph installation.

import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph,
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../terminal/records/runtime-terminal-state-records'
import type {
  CanonicalLeafEntry,
  WorkspaceLeafOrderScope
} from '../terminal/identity/leaf-record-patch'
import type { WorkspaceTabOrderScope } from '../terminal/identity/synced-tab-equality'
import type { ComposedGraphDelta } from '../terminal/surface/incremental-main-surface-composer'
import type { LeafRecordReuse } from './unchanged-leaf-record'

export type FinishInstalledWindowGraphArgs<
  TRendererGeneration,
  TScopedTitleAuthority,
  TPreviousTitleAuthority
> = {
  windowId: number
  graph: RuntimeSyncWindowGraph
  rendererGraph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph
  isAuthoritativeGraphPublisher: boolean
  rendererGeneration: TRendererGeneration
  scopedTitleAuthority: TScopedTitleAuthority
  previousTitleAuthority: TPreviousTitleAuthority
  mobileSessionResyncWorktrees: Set<string>
  absorbedMobileAliases: Map<string, string[]>
  changedMobileWorktrees: Set<string>
  boundStatusWorktrees: Set<string>
  rendererBindings: Map<string, string | null>
  previousLeaves: ReadonlyMap<string, RuntimeLeafRecord>
  settledLeaves?: Iterable<RuntimeLeafRecord>
  graphWasReady: boolean
  /** Authoritative graph was rebuilding after a renderer reload when this install began. */
  graphWasReloading?: boolean
  invalidateOrchestrationReply: boolean
}

export type InstalledWindowGraphActivityDelta = {
  anyTabMovedOrRemoved: boolean
  leafPtyChangedWorktrees: Set<string>
}

export type IncrementalWindowGraphHost = {
  windowId: number
  graph: RuntimeSyncWindowGraph
  rendererGraph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph
  graphDelta: ComposedGraphDelta
  trackedMainOwned: ReadonlySet<string> | null
  isAuthoritativeGraphPublisher: boolean
  rendererGeneration: string | null | undefined
  getTabs: () => ReadonlyMap<string, Readonly<RuntimeSyncedTab>>
  getLeaves: () => ReadonlyMap<string, RuntimeLeafRecord>
  leavesByPtyId: Map<string, readonly RuntimeLeafRecord[]>
  /** PTY ids dirtied since the last install; `null` walks all bound leaves. */
  dirtyPtyIds: ReadonlySet<string> | null
  /** Leaf keys whose installed PTY was provisionally retained while composed `ptyId` is null. */
  provisionalRetainedLeafKeys: Set<string>
  /** True when post-install settling must visit every bound leaf (e.g. dispatch contexts just appeared). */
  settleAllBoundLeaves: boolean
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  leafRecordReuse: LeafRecordReuse
  getLeafKey: (tabId: string, leafId: string) => string
  patchTabs: (
    upsertTabs: readonly RuntimeSyncedTab[],
    removedTabIds: readonly string[],
    canonicalTabs?: readonly RuntimeSyncedTab[] | (() => readonly RuntimeSyncedTab[]),
    workspaceScope?: WorkspaceTabOrderScope
  ) => boolean
  patchLeaves: (
    upserts: ReadonlyMap<string, RuntimeLeafRecord>,
    removedKeys: readonly string[],
    changedProcesslessLeaves: readonly string[] | null,
    canonicalLeaves?: readonly CanonicalLeafEntry[] | (() => readonly CanonicalLeafEntry[]),
    workspaceScope?: WorkspaceLeafOrderScope
  ) => boolean
  setLeavesByPtyId: (next: Map<string, RuntimeLeafRecord[]>) => void
  syncMobileSessionTabs: (
    mobileSessionResyncWorktrees: Set<string>,
    absorbedMobileAliases: Map<string, string[]>
  ) => Set<string>
  consumeWindowGraphMobileResync: (mobileSessionResyncWorktrees: Set<string>) => void
  captureRendererStatusBindings: (
    changedMobileWorktrees: Set<string>,
    boundStatusWorktrees: Set<string>
  ) => Map<string, string | null>
  nextTitleObservationSequence: () => number
  advanceGraphSequence: () => void
  graphSequence: () => number
  markPtyColdParked: (ptyId: string) => void
  clearPtyColdParked: (ptyId: string) => void
  isLeafRemountingLivePty: (ptyId: string, incomingPtyIds: Set<string>) => boolean
  captureMainOwnership: () => (worktreeId: string) => boolean
  graphLeafConnected: (ptyId: string | null, worktreeId: string, mainOwns: boolean) => boolean
  recordNonMainLeafPtyWorktree: (
    leaf: RuntimeSyncedLeaf,
    existing: RuntimeLeafRecord | undefined,
    existingPty: RuntimePtyWorktreeRecord | undefined
  ) => void
  retainOrInvalidateLeafHandle: (
    leafKey: string,
    nextLeaf: RuntimeLeafRecord,
    previousPtyId: string | null,
    ptyId: string | null,
    ptyGeneration: number
  ) => void
  reconcileRemovedLeaf: (
    oldLeafKey: string,
    oldLeaf: RuntimeLeafRecord,
    nextPtyIds: ReadonlySet<string>,
    upsertedRecords: ReadonlyMap<string, RuntimeLeafRecord>,
    removedLeafKeySet: ReadonlySet<string>
  ) => void
  pruneSleptLeafHandles: () => void
  followExportedPaneKeys: () => void
  reconcilePtyIncarnationHandles: () => void
  bumpGraphOnlyMobileChangedWorktrees: (
    visibleChangedWorktrees: Set<string>,
    changedMobileWorktrees: Set<string>
  ) => void
  finishInstalledGraph: (args: {
    mobileSessionResyncWorktrees: Set<string>
    absorbedMobileAliases: Map<string, string[]>
    changedMobileWorktrees: Set<string>
    boundStatusWorktrees: Set<string>
    rendererBindings: Map<string, string | null>
    previousLeafSnapshots: ReadonlyMap<string, RuntimeLeafRecord>
    settledLeaves?: Iterable<RuntimeLeafRecord>
    invalidateOrchestrationReply: boolean
  }) => void
}
