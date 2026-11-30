import { reconcileChatTabIdentities } from '../chat/agent-session-tab-identity'
import { botHomeSessionId, placeBotHomeInSnapshot } from '../chat/bot-home-snapshot'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { preserveTerminalRetirementProofs } from '../../terminal/surface/mobile-session-terminal-retirement-proof'
import { stampMobileSnapshotVersion } from '../publication/mobile-session-snapshot-version'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import {
  headlessMobileSnapshotContentUnchanged,
  mobileSnapshotIdentityUnchanged
} from '../publication/mobile-session-snapshot-equality'
import type { OrcaRuntimeWithMergePreservedHeadlessMobileSessionTabs as MergePreservedHeadlessMobileSessionTabsMethods } from './mobile-session-preservation'
import type { OrcaRuntimeWithStoredMobileSnapshotHasStalePreservedTab as StoredMobileSnapshotHasStalePreservedTabMethods } from './mobile-session-publication-preservation'
import { OrcaRuntimeWithWriteOrchestrationPointerPty } from '../../orchestration/terminal-authority/write-orchestration-pointer-pty'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { withAcceptedBrowserPageInventory } from '../inventory/mobile-session-inventory-base'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  collectRendererTabIdentityKeys,
  extractTitlePublisherSurfaceIds,
  indexPublishedSnapshotsByWorktree
} from './mobile-session-reconciliation-batch'
import {
  buildAcceptedRendererMobileSnapshot,
  collectChangedMobileWorktreeIds,
  collectHydrationTargetsForSync,
  filterRemovedMobileSessionSnapshots,
  reconcileAbsentMobileSessionWorktrees,
  reconcileUnchangedMobileSessionWorktrees
} from './mobile-session-reconciliation-fences'
import {
  applyPrecomputedMobileSessionFrame,
  MOBILE_RECONCILIATION_WORKER_MIN_BATCH,
  prepareEligibleMobileSessionBatchOffMain,
  type PrecomputedMobileSessionBatch
} from './mobile-session-reconciliation-worker-client'

export abstract class OrcaRuntimeWithSyncMobileSessionTabs extends OrcaRuntimeWithWriteOrchestrationPointerPty {
  storeMobileSessionSnapshot(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot {
    const existing = this.mobileSessionTabsByWorktree.get(worktreeId)
    snapshot = reconcileChatTabIdentities(snapshot, existing)
    // Only a windowless host places Home; an attached window's own placer already did, and main-owned layouts are not yet covered.
    const homeSessionId =
      ORCA_LAYOUT_OWNER_IS_MAIN || this.hasAuthoritativeWindow()
        ? null
        : botHomeSessionId(this.store, worktreeId)
    if (homeSessionId) {
      snapshot = placeBotHomeInSnapshot(
        snapshot,
        homeSessionId,
        getStructuredAgentSessionHost()?.getSessionTabId(homeSessionId) ?? null
      )
    }
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      const merged = startedMainTerminalSurfaces(this)?.withMainOrder(snapshot) ?? snapshot
      // Main-order-only rebuilds are no-ops unless occupant/publication/retirement evidence changed.
      if (
        existing &&
        mobileSnapshotIdentityUnchanged(existing, snapshot) &&
        headlessMobileSnapshotContentUnchanged(existing, merged) &&
        !headlessMobileSnapshotContentUnchanged(snapshot, merged)
      ) {
        return existing
      }
      snapshot = merged
    }
    snapshot = preserveTerminalRetirementProofs(snapshot, existing)
    const stamped = stampMobileSnapshotVersion(snapshot, existing)
    this.mobileSessionTabsByWorktree.set(worktreeId, stamped)
    return stamped
  }

  protected abstract buildPreservedHeadlessMobileSessionSnapshot(
    ...args: Parameters<
      MergePreservedHeadlessMobileSessionTabsMethods['buildPreservedHeadlessMobileSessionSnapshot']
    >
  ): ReturnType<
    MergePreservedHeadlessMobileSessionTabsMethods['buildPreservedHeadlessMobileSessionSnapshot']
  >

  protected abstract mergePreservedHeadlessMobileSessionTabs(
    ...args: Parameters<
      MergePreservedHeadlessMobileSessionTabsMethods['mergePreservedHeadlessMobileSessionTabs']
    >
  ): ReturnType<
    MergePreservedHeadlessMobileSessionTabsMethods['mergePreservedHeadlessMobileSessionTabs']
  >

  protected abstract releaseRuntimeSessionOwnershipForRendererRetiredTabs(
    ...args: Parameters<
      MergePreservedHeadlessMobileSessionTabsMethods['releaseRuntimeSessionOwnershipForRendererRetiredTabs']
    >
  ): ReturnType<
    MergePreservedHeadlessMobileSessionTabsMethods['releaseRuntimeSessionOwnershipForRendererRetiredTabs']
  >

  protected abstract storedMobileSnapshotHasStalePreservedTab(
    ...args: Parameters<
      StoredMobileSnapshotHasStalePreservedTabMethods['storedMobileSnapshotHasStalePreservedTab']
    >
  ): ReturnType<
    StoredMobileSnapshotHasStalePreservedTabMethods['storedMobileSnapshotHasStalePreservedTab']
  >

  protected prepareMobileSessionTabsBatchOffMain(
    windowId: number,
    graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph
  ): Promise<PrecomputedMobileSessionBatch | null> | null {
    const snapshots = graph.mobileSessionTabs
    if (
      !snapshots ||
      snapshots.length < MOBILE_RECONCILIATION_WORKER_MIN_BATCH ||
      ORCA_LAYOUT_OWNER_IS_MAIN ||
      windowId === HEADLESS_RUNTIME_WINDOW_ID ||
      this.nativeChatDraftResolutions.hasPending()
    ) {
      return null
    }
    const rendererGeneration = 'rendererGeneration' in graph ? graph.rendererGeneration : undefined
    return prepareEligibleMobileSessionBatchOffMain({
      snapshots,
      publishedSnapshots: snapshots,
      includeTitlePublisher: typeof rendererGeneration === 'string',
      isRemovedWorktree: (worktreeId) => this.removedMobileSessionWorktreeIds.has(worktreeId),
      getExistingSnapshot: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
      getAcceptedSnapshot: (worktreeId) =>
        this.acceptedRendererMobileSnapshotByWorktree.get(worktreeId),
      hasHostAuthoritativeTerminalMembership: (worktreeId) =>
        this.hasHostAuthoritativeTerminalMembershipForWorktree(worktreeId)
    })
  }

  // Returns the worktrees whose stored snapshot object changed during this
  // sync, so the caller can fan out only actually-changed worktrees.
  protected syncMobileSessionTabs(
    snapshots: RuntimeMobileSessionTabsPublication[] | undefined,
    unchangedWorktreeIds?: string[],
    resyncWorktreeIds = new Set<string>(),
    rendererGeneration?: string | null,
    publishedSnapshots?: RuntimeMobileSessionTabsPublication[],
    precomputed?: PrecomputedMobileSessionBatch | null
  ): Set<string> {
    const changedWorktreeIds = new Set<string>()
    if (snapshots === undefined) {
      return changedWorktreeIds
    }
    const { acceptedSnapshots, blockedRecreatedWorktreeIds } = filterRemovedMobileSessionSnapshots({
      snapshots,
      removedWorktreeIds: this.removedMobileSessionWorktreeIds,
      rendererGeneration,
      getWorktreeInstanceId: (worktreeId) => this.store?.getWorktreeMeta(worktreeId)?.instanceId
    })
    const before = new Map(this.mobileSessionTabsByWorktree)
    this.restoreLivePairedRendererSessionOwnedMobileTerminals(null, {
      missingSnapshotOnly: true,
      notify: false
    })
    const worktreeSessionsToHydrate = collectHydrationTargetsForSync(
      this.getWorkspaceSessionHydrationTargets(Boolean(this.offscreenBrowserBackend)),
      acceptedSnapshots,
      Boolean(this.offscreenBrowserBackend)
    )
    for (const [worktreeId, workspaceSession] of worktreeSessionsToHydrate) {
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
        allowAttachedWindow: true,
        onlyRuntimeOwnedTerminals: true,
        ...(workspaceSession ? { runtimeOwnedTerminalCandidateKnown: true, workspaceSession } : {})
      })
    }
    const nextWorktrees = new Set<string>()
    const incomingWorktreeIds = new Set(acceptedSnapshots.map((snapshot) => snapshot.worktree))
    for (const worktreeId of blockedRecreatedWorktreeIds) {
      nextWorktrees.add(worktreeId)
    }
    reconcileUnchangedMobileSessionWorktrees({
      unchangedWorktreeIds,
      incomingWorktreeIds,
      nextWorktrees,
      resyncWorktreeIds,
      removedWorktreeIds: this.removedMobileSessionWorktreeIds,
      getExisting: (worktreeId) => this.mobileSessionTabsByWorktree.get(worktreeId),
      getAccepted: (worktreeId) => this.acceptedRendererMobileSnapshotByWorktree.get(worktreeId),
      hasStalePreservedTab: (existing, keys) =>
        this.storedMobileSnapshotHasStalePreservedTab(existing, keys),
      clearAccepted: (worktreeId) =>
        this.acceptedRendererMobileSnapshotByWorktree.delete(worktreeId)
    })
    const includeTitlePublisher =
      this.authoritativeWindowId !== null &&
      this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      typeof rendererGeneration === 'string'
    const canApplyPrecomputed =
      precomputed != null &&
      precomputed.includeTitlePublisher === includeTitlePublisher &&
      !ORCA_LAYOUT_OWNER_IS_MAIN &&
      this.hasAuthoritativeWindow() &&
      !this.nativeChatDraftResolutions.hasPending()
    const structuredChatHost = canApplyPrecomputed ? getStructuredAgentSessionHost() : null
    const precomputedChangedResolved = new Set<string>()
    let publishedByWorktree: Map<string, RuntimeMobileSessionTabsPublication> | undefined
    for (const frame of acceptedSnapshots) {
      nextWorktrees.add(frame.worktree)
      const existing = this.mobileSessionTabsByWorktree.get(frame.worktree)
      // Order renderer frames by their own accepted pair; main-local version bumps must not reject newer renderer revisions.
      const accepted = this.acceptedRendererMobileSnapshotByWorktree.get(frame.worktree)
      const pre = canApplyPrecomputed ? precomputed.byFrame.get(frame) : undefined
      if (pre && existing === pre.capturedExisting && accepted === pre.capturedAccepted) {
        applyPrecomputedMobileSessionFrame({
          frame,
          existing,
          item: pre.item,
          includeTitlePublisher,
          authoritativeWindowId: this.authoritativeWindowId,
          rendererGeneration,
          reconcileChat: structuredChatHost ? reconcileChatTabIdentities : (s) => s,
          storeReconciledChatSnapshot: (w, s) => this.storeMobileSessionSnapshot(w, s),
          setWithPtyIds: (w, s, p) => this.mobileSessionTabsByWorktree.setWithPtyIds(w, s, p),
          setAccepted: (w, e) => this.acceptedRendererMobileSnapshotByWorktree.set(w, e),
          deleteAccepted: (w) => this.acceptedRendererMobileSnapshotByWorktree.delete(w),
          resyncWorktreeIds,
          changedWorktreeIds,
          precomputedChangedResolved
        })
        continue
      }
      if (
        accepted &&
        accepted.publicationEpoch === frame.publicationEpoch &&
        frame.snapshotVersion <= accepted.rendererVersion &&
        // Re-merge the exact accepted revision to prune stale host-only preservation; skip strictly older frames until a current resend.
        !(
          existing &&
          frame.snapshotVersion === accepted.rendererVersion &&
          this.storedMobileSnapshotHasStalePreservedTab(existing, accepted.rendererTabIdentityKeys)
        )
      ) {
        continue
      }
      const snapshot = withAcceptedBrowserPageInventory(frame, accepted)
      if (!snapshot) {
        // Keep the stored snapshot (and its inventory) until the full resend; the dropped pair lets that resend through.
        resyncWorktreeIds.add(frame.worktree)
        this.acceptedRendererMobileSnapshotByWorktree.delete(frame.worktree)
        continue
      }
      this.nativeChatDraftResolutions.reconcile(snapshot)
      const launchDraftFencedSnapshot = this.nativeChatDraftResolutions.applyFence(snapshot)
      const fencedSnapshot = this.applyMobileSessionRetirementFences(launchDraftFencedSnapshot)
      this.releaseRuntimeSessionOwnershipForRendererRetiredTabs(fencedSnapshot, existing)
      const nextSnapshot = this.mergePreservedHeadlessMobileSessionTabs(fencedSnapshot, existing)
      // Keep stored versions strictly increasing past main-local bumps or clients discard accepted renderer content as stale.
      const storedVersion = existing
        ? Math.max(nextSnapshot.snapshotVersion, existing.snapshotVersion + 1)
        : nextSnapshot.snapshotVersion
      this.storeMobileSessionSnapshot(
        snapshot.worktree,
        storedVersion === nextSnapshot.snapshotVersion
          ? nextSnapshot
          : { ...nextSnapshot, snapshotVersion: storedVersion }
      )
      if (includeTitlePublisher && publishedByWorktree === undefined) {
        publishedByWorktree = indexPublishedSnapshotsByWorktree(publishedSnapshots)
      }
      this.acceptedRendererMobileSnapshotByWorktree.set(
        snapshot.worktree,
        buildAcceptedRendererMobileSnapshot({
          publicationEpoch: snapshot.publicationEpoch,
          rendererVersion: snapshot.snapshotVersion,
          rendererTabCount: fencedSnapshot.tabs.length,
          rendererTabIdentityKeys: collectRendererTabIdentityKeys(fencedSnapshot.tabs),
          worktreeInstanceId: snapshot.worktreeInstanceId,
          browserPageInventory: snapshot.browserPageInventory,
          includeTitlePublisher,
          authoritativeWindowId: this.authoritativeWindowId,
          rendererGeneration,
          titlePublisherSurfaceIds: includeTitlePublisher
            ? extractTitlePublisherSurfaceIds(publishedByWorktree?.get(snapshot.worktree))
            : []
        })
      )
    }
    reconcileAbsentMobileSessionWorktrees({
      snapshotsByWorktree: this.mobileSessionTabsByWorktree,
      nextWorktrees,
      buildPreserved: (existing) => this.buildPreservedHeadlessMobileSessionSnapshot(existing),
      storePreserved: (worktreeId, preserved) =>
        this.storeMobileSessionSnapshot(worktreeId, preserved),
      clearAccepted: (worktreeId) =>
        this.acceptedRendererMobileSnapshotByWorktree.delete(worktreeId),
      removeWorktree: (worktreeId) => {
        this.mobileSessionTabsByWorktree.delete(worktreeId)
        this.mobileSessionTabsAgentStatusHeartbeat.removeWorktree(worktreeId)
        this.acceptedRendererMobileSnapshotByWorktree.delete(worktreeId)
        this.cancelScheduledMobileSessionTabsChanged(worktreeId)
        this.notifyMobileSessionTabsRemoved(worktreeId)
      }
    })
    collectChangedMobileWorktreeIds(
      before,
      this.mobileSessionTabsByWorktree,
      precomputedChangedResolved,
      changedWorktreeIds
    )
    return changedWorktreeIds
  }
}
