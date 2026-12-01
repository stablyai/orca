import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionSnapshotTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { hasHostAuthoritativeTerminalMembership } from '../../../persistence/terminal-topology/pane-ownership/terminal-topology-membership'
import { preserveTerminalRetirementProofs } from '../../terminal/surface/mobile-session-terminal-retirement-proof'
import { reconcileChatTabIdentities } from '../chat/agent-session-tab-identity'
import { stampMobileSnapshotVersion } from '../publication/mobile-session-snapshot-version'
import type { MobileSessionSnapshotsByWorktree } from '../publication/mobile-session-snapshots-by-worktree'
import type {
  MobileSessionReconciliationAcceptedState,
  MobileSessionReconciliationFrameOutcome
} from './mobile-session-reconciliation-core'
import { reconcileMobileSessionBatchOffMain } from './mobile-session-reconciliation-worker-client'

export const MOBILE_SESSION_RECONCILE_OFFLOAD_MIN_FRAMES = 16

export type MobileSessionDirtyTracker = { all: boolean; keys: Set<string> }

export type PreparedMobileSessionTabsBatch = {
  frames: readonly RuntimeMobileSessionTabsPublication[]
  outcomesByWorktree: Map<string, MobileSessionReconciliationFrameOutcome>
  deferredMainWorktrees: Set<string>
  dirtyTracker: MobileSessionDirtyTracker
  deferStoreFinalization: boolean
  includeTitlePublisher: boolean
}

export type AcceptedRendererSnapshotRecord = {
  publicationEpoch: string
  rendererVersion: number
  rendererTabCount: number
  rendererTabIdentityKeys: ReadonlySet<string>
  worktreeInstanceId?: string
  browserPageInventory?: RuntimeMobileSessionTabsSnapshot['browserPageInventory']
}

export type PrepareMobileSessionBatchHost = {
  mobileSessionTabsByWorktree: MobileSessionSnapshotsByWorktree
  acceptedRendererMobileSnapshotByWorktree: ReadonlyMap<string, AcceptedRendererSnapshotRecord>
  removedMobileSessionWorktreeIds: ReadonlyMap<string, unknown>
  terminalTopologyRevisionByRepoId: ReadonlyMap<string, number>
  hasDraftResolutions: boolean
  getWorkspaceSessionForWorktree(worktreeId: string): WorkspaceSessionState | null | undefined
  collectPreservedTabs(
    existing: RuntimeMobileSessionTabsSnapshot,
    incoming: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionSnapshotTab[]
  hasStalePreservedTab(
    existing: RuntimeMobileSessionTabsSnapshot,
    rendererTabIdentityKeys: ReadonlySet<string>
  ): boolean
}

export async function prepareOffMainMobileSessionTabsBatch(
  host: PrepareMobileSessionBatchHost,
  windowId: number,
  snapshots: readonly RuntimeMobileSessionTabsPublication[] | undefined,
  publishedSnapshots: readonly RuntimeMobileSessionTabsPublication[] | undefined,
  rendererGeneration?: string | null
): Promise<PreparedMobileSessionTabsBatch | undefined> {
  if (!snapshots || snapshots.length < MOBILE_SESSION_RECONCILE_OFFLOAD_MIN_FRAMES) {
    return undefined
  }
  const dirtyTracker = host.mobileSessionTabsByWorktree.beginMutationTracking()
  const deferredMainWorktrees = new Set<string>()
  const frames: RuntimeMobileSessionTabsPublication[] = []
  let existingByWorktree: Record<string, RuntimeMobileSessionTabsSnapshot> | undefined
  let acceptedByWorktree: Record<string, MobileSessionReconciliationAcceptedState> | undefined
  let preservedTabsByWorktree:
    | Record<string, readonly RuntimeMobileSessionSnapshotTab[]>
    | undefined

  for (const frame of snapshots) {
    if (host.removedMobileSessionWorktreeIds.has(frame.worktree) || host.hasDraftResolutions) {
      deferredMainWorktrees.add(frame.worktree)
      continue
    }
    if (frame.tabs.some((tab) => tab.type === 'terminal')) {
      const session = host.getWorkspaceSessionForWorktree(frame.worktree) ?? undefined
      const repoId = getRepoIdFromWorktreeId(frame.worktree)
      if (
        hasHostAuthoritativeTerminalMembership(session, frame.worktree) ||
        (session === undefined && host.terminalTopologyRevisionByRepoId.has(repoId))
      ) {
        deferredMainWorktrees.add(frame.worktree)
        continue
      }
    }
    frames.push(frame)
    const existing = host.mobileSessionTabsByWorktree.get(frame.worktree)
    if (existing) {
      existingByWorktree ??= {}
      existingByWorktree[frame.worktree] = existing
      const preserved = host.collectPreservedTabs(existing, frame)
      if (preserved.length > 0) {
        preservedTabsByWorktree ??= {}
        preservedTabsByWorktree[frame.worktree] = preserved
      }
    }
    const accepted = host.acceptedRendererMobileSnapshotByWorktree.get(frame.worktree)
    if (accepted) {
      acceptedByWorktree ??= {}
      acceptedByWorktree[frame.worktree] = {
        publicationEpoch: accepted.publicationEpoch,
        rendererVersion: accepted.rendererVersion,
        ...(accepted.worktreeInstanceId !== undefined
          ? { worktreeInstanceId: accepted.worktreeInstanceId }
          : {}),
        ...(accepted.browserPageInventory !== undefined
          ? { browserPageInventory: accepted.browserPageInventory }
          : {}),
        ...(existing &&
        frame.snapshotVersion === accepted.rendererVersion &&
        host.hasStalePreservedTab(existing, accepted.rendererTabIdentityKeys)
          ? { hasStalePreservedTab: true }
          : {})
      }
    }
  }

  if (frames.length < MOBILE_SESSION_RECONCILE_OFFLOAD_MIN_FRAMES) {
    host.mobileSessionTabsByWorktree.endMutationTracking(dirtyTracker)
    return undefined
  }
  const includeTitlePublisher =
    windowId !== HEADLESS_RUNTIME_WINDOW_ID && typeof rendererGeneration === 'string'
  const deferStoreFinalization =
    ORCA_LAYOUT_OWNER_IS_MAIN || windowId === HEADLESS_RUNTIME_WINDOW_ID
  try {
    const result = await reconcileMobileSessionBatchOffMain({
      frames,
      ...(publishedSnapshots && publishedSnapshots !== snapshots ? { publishedSnapshots } : {}),
      includeTitlePublisher,
      ...(existingByWorktree ? { existingByWorktree } : {}),
      ...(acceptedByWorktree ? { acceptedByWorktree } : {}),
      ...(preservedTabsByWorktree ? { preservedTabsByWorktree } : {}),
      deferStoreFinalization
    })
    const outcomesByWorktree = new Map<string, MobileSessionReconciliationFrameOutcome>()
    for (const outcome of result.outcomes) {
      outcomesByWorktree.set(outcome.worktree, outcome)
    }
    return {
      frames,
      outcomesByWorktree,
      deferredMainWorktrees,
      dirtyTracker,
      deferStoreFinalization,
      includeTitlePublisher
    }
  } catch (error: unknown) {
    host.mobileSessionTabsByWorktree.endMutationTracking(dirtyTracker)
    console.warn('[mobile-session-tabs] Off-main reconciliation failed:', error)
    return undefined
  }
}

export type ApplyOffMainOutcomeHost = {
  authoritativeWindowId: number | null
  mobileSessionTabsByWorktree: MobileSessionSnapshotsByWorktree
  acceptedRendererMobileSnapshotByWorktree: Map<
    string,
    AcceptedRendererSnapshotRecord & {
      titlePublisher?: {
        windowId: number
        rendererGeneration: string
        surfaceIds: ReadonlySet<string>
      }
    }
  >
  releaseRetiredTabs(
    incoming: RuntimeMobileSessionTabsSnapshot,
    existing: RuntimeMobileSessionTabsSnapshot
  ): void
  storeSnapshot(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot
}

export function reconcileUnchangedMobileSessionWorktrees(
  host: {
    mobileSessionTabsByWorktree: MobileSessionSnapshotsByWorktree
    acceptedRendererMobileSnapshotByWorktree: Map<string, AcceptedRendererSnapshotRecord>
    removedMobileSessionWorktreeIds: ReadonlyMap<string, { rejectedPublication?: boolean }>
    hasStalePreservedTab(
      existing: RuntimeMobileSessionTabsSnapshot,
      keys: ReadonlySet<string>
    ): boolean
  },
  unchangedWorktreeIds: readonly string[] | undefined,
  incomingWorktreeIds: ReadonlySet<string>,
  nextWorktrees: Set<string>,
  resyncWorktreeIds: Set<string>
): void {
  for (const worktreeId of unchangedWorktreeIds ?? []) {
    const existing = host.mobileSessionTabsByWorktree.get(worktreeId)
    const accepted = host.acceptedRendererMobileSnapshotByWorktree.get(worktreeId)
    if (existing) {
      nextWorktrees.add(worktreeId)
    }
    if (!existing && host.removedMobileSessionWorktreeIds.get(worktreeId)?.rejectedPublication) {
      nextWorktrees.add(worktreeId)
      continue
    }
    if (
      existing &&
      accepted &&
      (existing.publicationEpoch === accepted.publicationEpoch ||
        existing.publicationEpoch.startsWith(`${accepted.publicationEpoch}:headless-merge:`)) &&
      existing.tabs.length >= accepted.rendererTabCount &&
      (existing.tabs.length === accepted.rendererTabCount ||
        !host.hasStalePreservedTab(existing, accepted.rendererTabIdentityKeys))
    ) {
      continue
    }
    if (!incomingWorktreeIds.has(worktreeId)) {
      resyncWorktreeIds.add(worktreeId)
    }
    host.acceptedRendererMobileSnapshotByWorktree.delete(worktreeId)
  }
}

export function applyOffMainMobileSessionOutcome(
  host: ApplyOffMainOutcomeHost,
  outcome: MobileSessionReconciliationFrameOutcome,
  preparedBatch: PreparedMobileSessionTabsBatch,
  existing: RuntimeMobileSessionTabsSnapshot | undefined,
  resyncWorktreeIds: Set<string>,
  includeTitlePublisher: boolean,
  rendererGeneration: string | null | undefined
): void {
  if (outcome.kind === 'skipped') {
    return
  }
  if (outcome.kind === 'resync') {
    resyncWorktreeIds.add(outcome.worktree)
    host.acceptedRendererMobileSnapshotByWorktree.delete(outcome.worktree)
    return
  }
  const committed: RuntimeMobileSessionTabsSnapshot =
    outcome.snapshot ?? preparedBatch.frames[outcome.reuseFrameIndex!]!
  if (existing) {
    host.releaseRetiredTabs(committed, existing)
  }
  if (preparedBatch.deferStoreFinalization) {
    host.storeSnapshot(outcome.worktree, committed)
  } else {
    const reconciled = reconcileChatTabIdentities(committed, existing)
    const stored =
      reconciled === committed
        ? committed
        : stampMobileSnapshotVersion(
            preserveTerminalRetirementProofs(reconciled, existing),
            existing
          )
    host.mobileSessionTabsByWorktree.set(outcome.worktree, stored)
  }
  host.acceptedRendererMobileSnapshotByWorktree.set(outcome.worktree, {
    publicationEpoch: outcome.publicationEpoch,
    rendererVersion: outcome.rendererVersion,
    rendererTabCount: outcome.rendererTabCount,
    rendererTabIdentityKeys: new Set(outcome.rendererTabIdentityKeys),
    ...(outcome.worktreeInstanceId !== undefined
      ? { worktreeInstanceId: outcome.worktreeInstanceId }
      : {}),
    ...(outcome.browserPageInventory !== undefined
      ? { browserPageInventory: outcome.browserPageInventory }
      : {}),
    ...(includeTitlePublisher
      ? {
          titlePublisher: {
            windowId: host.authoritativeWindowId!,
            rendererGeneration: rendererGeneration!,
            surfaceIds: new Set(outcome.titlePublisherSurfaceIds ?? [])
          }
        }
      : {})
  })
}
