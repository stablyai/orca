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
import {
  buildAcceptedRendererMobileSnapshot,
  createPublishedSnapshotLookup,
  filterAcceptedMobileSessionSnapshots,
  isAcceptedSnapshotOwnedByOtherLiveWindow,
  isPreservedMobileSnapshotNoOp,
  MobileSessionSyncTracker,
  reconcileUnchangedMobileWorktrees,
  shouldSkipAcceptedRendererFrame
} from './mobile-session-sync-tracker'
import type { OrcaRuntimeWithMergePreservedHeadlessMobileSessionTabs as MergePreservedHeadlessMobileSessionTabsMethods } from './mobile-session-preservation'
import type { OrcaRuntimeWithStoredMobileSnapshotHasStalePreservedTab as StoredMobileSnapshotHasStalePreservedTabMethods } from './mobile-session-publication-preservation'
import { OrcaRuntimeWithWriteOrchestrationPointerPty } from '../../orchestration/terminal-authority/write-orchestration-pointer-pty'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { withAcceptedBrowserPageInventory } from '../inventory/mobile-session-inventory-base'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getMobileSessionSnapshotTabIdentityKeys } from '../../session-lifecycle/projection/mobile-session-tab-merge'
import {
  absorbHeadlessStructuredAliasSnapshots,
  resolveLocalStructuredSessionSnapshotKey
} from './mobile-session-structured-alias-merge'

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

  resolveLocalStructuredSessionSnapshotWorktreeId(worktreeId: string): string {
    return resolveLocalStructuredSessionSnapshotKey(
      this.mobileSessionTabsByWorktree,
      (id) => this.workspaceSessions.tryGetHostId(id),
      worktreeId
    )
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

  // Returns the worktrees whose stored snapshot object changed during this
  // sync, so the caller can fan out only actually-changed worktrees.
  protected syncMobileSessionTabs(
    snapshots: RuntimeMobileSessionTabsPublication[] | undefined,
    unchangedWorktreeIds?: string[],
    resyncWorktreeIds = new Set<string>(),
    rendererGeneration?: string | null,
    publishedSnapshots?: RuntimeMobileSessionTabsPublication[],
    onTitleAuthorityMutated?: (worktreeId: string) => void,
    publisherWindowId: number | null = this.authoritativeWindowId
  ): Set<string> {
    const changedWorktreeIds = new Set<string>()
    if (snapshots === undefined) {
      return changedWorktreeIds
    }
    const isOwnedByOtherLiveWindow = (worktreeId: string): boolean =>
      isAcceptedSnapshotOwnedByOtherLiveWindow(
        this.acceptedRendererMobileSnapshotByWorktree,
        worktreeId,
        publisherWindowId,
        (id) => (this.windowPublishers.get(id)?.status ?? 'unavailable') !== 'unavailable'
      )
    // Immutable snapshots and the accept gate make reference identity detect actual changes without rebroadcasting unchanged resends.
    const deleteAccepted = (worktreeId: string): void => {
      onTitleAuthorityMutated?.(worktreeId)
      this.acceptedRendererMobileSnapshotByWorktree.delete(worktreeId)
    }
    const retireWorktree = (worktreeId: string): void => {
      this.mobileSessionTabsByWorktree.delete(worktreeId)
      this.mobileSessionTabsAgentStatusHeartbeat.removeWorktree(worktreeId)
      deleteAccepted(worktreeId)
      this.cancelScheduledMobileSessionTabsChanged(worktreeId)
      this.notifyMobileSessionTabsRemoved(worktreeId)
    }
    const { acceptedSnapshots, blockedRecreatedWorktreeIds } = filterAcceptedMobileSessionSnapshots(
      {
        snapshots,
        removedFences: this.removedMobileSessionWorktreeIds,
        getWorktreeMeta: (worktreeId) => this.store?.getWorktreeMeta(worktreeId),
        rendererGeneration
      }
    )
    const tracker = new MobileSessionSyncTracker(this.mobileSessionTabsByWorktree)
    if (this.pairedRendererSessionOwnedPtyIds.size > 0) {
      for (const ptyId of this.pairedRendererSessionOwnedPtyIds) {
        const pty = this.ptysById.get(ptyId)
        if (pty) {
          tracker.recordBefore(pty.worktreeId)
        }
      }
      this.restoreLivePairedRendererSessionOwnedMobileTerminals(null, {
        missingSnapshotOnly: true,
        notify: false
      })
    }
    // Scan each persisted host partition once per graph sync, not once per workspace.
    const worktreeSessionsToHydrate = new Map<string, WorkspaceSessionState | null>(
      this.getWorkspaceSessionHydrationTargets(Boolean(this.offscreenBrowserBackend))
    )
    if (this.offscreenBrowserBackend) {
      for (const snapshot of acceptedSnapshots) {
        if (!worktreeSessionsToHydrate.has(snapshot.worktree)) {
          worktreeSessionsToHydrate.set(snapshot.worktree, null)
        }
      }
    }
    // Empty renderer frames after HUB restart must retain SSH panes saved in this host partition.
    for (const [worktreeId, workspaceSession] of worktreeSessionsToHydrate) {
      tracker.recordBefore(worktreeId)
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
        allowAttachedWindow: true,
        onlyRuntimeOwnedTerminals: true,
        ...(workspaceSession ? { runtimeOwnedTerminalCandidateKnown: true, workspaceSession } : {})
      })
    }
    const incomingWorktreeIds =
      acceptedSnapshots.length > 0
        ? new Set(acceptedSnapshots.map((snapshot) => snapshot.worktree))
        : null
    const unchangedWorktreeSet =
      unchangedWorktreeIds && unchangedWorktreeIds.length > 0 ? new Set(unchangedWorktreeIds) : null
    for (const worktreeId of blockedRecreatedWorktreeIds) {
      tracker.markNext(worktreeId, this.mobileSessionTabsByWorktree.has(worktreeId))
    }
    const mainWrites = this.captureMainOwnership()
    tracker.markMainWritten(mainWrites)
    // Renderers omit unchanged snapshots; keep them live unless accepted state is missing or preserved runtime rows went stale, then request republish.
    reconcileUnchangedMobileWorktrees({
      unchangedWorktreeIds,
      mainWrites,
      snapshots: this.mobileSessionTabsByWorktree,
      acceptedByWorktree: this.acceptedRendererMobileSnapshotByWorktree,
      removedFences: this.removedMobileSessionWorktreeIds,
      incomingWorktreeIds,
      tracker,
      resyncWorktreeIds,
      isOwnedByOtherLiveWindow,
      hasStalePreservedTab: (stored, keys) =>
        this.storedMobileSnapshotHasStalePreservedTab(stored, keys),
      deleteAccepted
    })
    const getPublishedSnapshot = createPublishedSnapshotLookup(publishedSnapshots)
    for (const frame of acceptedSnapshots) {
      const existing = this.mobileSessionTabsByWorktree.get(frame.worktree)
      tracker.markNext(frame.worktree, existing !== undefined)
      // Order renderer frames by their own accepted pair; main-local version bumps must not reject newer renderer revisions.
      const accepted = this.acceptedRendererMobileSnapshotByWorktree.get(frame.worktree)
      if (
        shouldSkipAcceptedRendererFrame(frame, existing, accepted, (stored, keys) =>
          this.storedMobileSnapshotHasStalePreservedTab(stored, keys)
        )
      ) {
        continue
      }
      const snapshot = withAcceptedBrowserPageInventory(frame, accepted)
      if (!snapshot) {
        // Keep the stored snapshot (and its inventory) until the full resend; the dropped pair lets that resend through.
        resyncWorktreeIds.add(frame.worktree)
        deleteAccepted(frame.worktree)
        continue
      }
      this.nativeChatDraftResolutions.reconcile(snapshot)
      const launchDraftFencedSnapshot = this.nativeChatDraftResolutions.applyFence(snapshot)
      const fencedSnapshot = this.applyMobileSessionRetirementFences(launchDraftFencedSnapshot)
      this.releaseRuntimeSessionOwnershipForRendererRetiredTabs(fencedSnapshot, existing)
      const absorbed = absorbHeadlessStructuredAliasSnapshots({
        snapshots: this.mobileSessionTabsByWorktree,
        frameWorktree: frame.worktree,
        existing,
        incomingWorktreeIds,
        unchangedWorktreeIds: unchangedWorktreeSet,
        hasAcceptedRendererSnapshot: (id) => this.acceptedRendererMobileSnapshotByWorktree.has(id),
        tryGetHostId: (id) => this.workspaceSessions.tryGetHostId(id)
      })
      for (const aliasId of absorbed.absorbedWorktreeIds) {
        retireWorktree(aliasId)
      }
      const nextSnapshot = this.mergePreservedHeadlessMobileSessionTabs(
        fencedSnapshot,
        absorbed.existing
      )
      // Keep stored versions strictly increasing past main-local bumps or clients discard accepted renderer content as stale.
      const storedVersion = existing
        ? Math.max(nextSnapshot.snapshotVersion, existing.snapshotVersion + 1)
        : nextSnapshot.snapshotVersion
      tracker.recordBefore(snapshot.worktree)
      this.storeMobileSessionSnapshot(
        snapshot.worktree,
        storedVersion === nextSnapshot.snapshotVersion
          ? nextSnapshot
          : { ...nextSnapshot, snapshotVersion: storedVersion }
      )
      if (!existing) {
        tracker.noteInserted()
      }
      onTitleAuthorityMutated?.(snapshot.worktree)
      this.acceptedRendererMobileSnapshotByWorktree.set(
        snapshot.worktree,
        buildAcceptedRendererMobileSnapshot({
          publisherWindowId,
          rendererGeneration,
          snapshot,
          fencedTabCount: fencedSnapshot.tabs.length,
          fencedTabIdentityKeys: new Set(
            fencedSnapshot.tabs.flatMap((tab) => getMobileSessionSnapshotTabIdentityKeys(tab))
          ),
          publishedSnapshot: getPublishedSnapshot(snapshot.worktree)
        })
      )
    }
    if (tracker.hasUnretainedWorktrees()) {
      for (const [worktreeId, existing] of Array.from(this.mobileSessionTabsByWorktree)) {
        if (!tracker.nextWorktrees.has(worktreeId)) {
          if (isOwnedByOtherLiveWindow(worktreeId)) {
            tracker.nextWorktrees.add(worktreeId)
            continue
          }
          const preserved = this.buildPreservedHeadlessMobileSessionSnapshot(existing)
          if (preserved) {
            // Equal publisher epoch and identical retained tab objects mean no content change; keep the entry to avoid no-op fanout.
            if (!isPreservedMobileSnapshotNoOp(existing, preserved)) {
              tracker.recordBefore(worktreeId)
              this.storeMobileSessionSnapshot(worktreeId, preserved)
            }
            // Preserved entries are no longer renderer publications; the next renderer frame must re-merge even with a reused pair.
            deleteAccepted(worktreeId)
            tracker.nextWorktrees.add(worktreeId)
          } else {
            retireWorktree(worktreeId)
          }
        }
      }
    }
    return tracker.collectChangedWorktrees()
  }
}
