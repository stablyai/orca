import { withOwnSurfacesOnly } from '../person/teammate-workspace-surfaces'
import { windowOwns } from '../person/person-workspace-target'
import { reconcileChatTabIdentities } from '../chat/agent-session-tab-identity'
import { placeBotHomeInSnapshot, tabListHomeSessionId } from '../chat/bot-home-snapshot'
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
  buildRendererTitlePublisher,
  createPublishedSnapshotLookup,
  isPreservedMobileSnapshotNoOp,
  MobileSessionSyncTracker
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

export abstract class OrcaRuntimeWithSyncMobileSessionTabs extends OrcaRuntimeWithWriteOrchestrationPointerPty {
  storeMobileSessionSnapshot(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot {
    const existing = this.mobileSessionTabsByWorktree.get(worktreeId)
    snapshot = reconcileChatTabIdentities(snapshot, existing)
    // Only a windowless host places Home; an attached window's own placer already did, and main-owned layouts are not yet covered.
    // A teammate's own workspace has no window placer and places its reader's Home.
    const homeSessionId =
      ORCA_LAYOUT_OWNER_IS_MAIN || (windowOwns(worktreeId) && this.hasAuthoritativeWindow())
        ? null
        : tabListHomeSessionId(this.store, worktreeId)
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
    // Rule 4: a list shows only its own terminals and pages, whichever projection made it.
    snapshot = withOwnSurfacesOnly(snapshot, this.ptysById, this)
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

  // Returns the worktrees whose stored snapshot object changed during this
  // sync, so the caller can fan out only actually-changed worktrees.
  protected syncMobileSessionTabs(
    snapshots: RuntimeMobileSessionTabsPublication[] | undefined,
    unchangedWorktreeIds?: string[],
    resyncWorktreeIds = new Set<string>(),
    rendererGeneration?: string | null,
    publishedSnapshots?: RuntimeMobileSessionTabsPublication[],
    onTitleAuthorityMutated?: (worktreeId: string) => void
  ): Set<string> {
    const changedWorktreeIds = new Set<string>()
    if (snapshots === undefined) {
      return changedWorktreeIds
    }
    // Immutable snapshots and the accept gate make reference identity detect actual changes without rebroadcasting unchanged resends.
    const deleteAccepted = (worktreeId: string): void => {
      onTitleAuthorityMutated?.(worktreeId)
      this.acceptedRendererMobileSnapshotByWorktree.delete(worktreeId)
    }
    const blockedRecreatedWorktreeIds = new Set<string>()
    const acceptedSnapshots = snapshots.filter((snapshot) => {
      const fence = this.removedMobileSessionWorktreeIds.get(snapshot.worktree)
      if (!fence) {
        return true
      }
      const reject = (): false => {
        blockedRecreatedWorktreeIds.add(snapshot.worktree)
        fence.rejectedPublication = true
        return false
      }
      const currentMeta = this.store?.getWorktreeMeta(snapshot.worktree)
      if (!currentMeta) {
        return reject()
      }
      if (snapshot.worktreeInstanceId !== undefined) {
        // Catalog instanceId mismatch proves this is not the current occupant; no removed-id memory is needed.
        if (snapshot.worktreeInstanceId !== currentMeta.instanceId) {
          return reject()
        }
        // Successor identity closes the race; instanceId mismatch then fences old-occupant frames.
        this.removedMobileSessionWorktreeIds.delete(snapshot.worktree)
        return true
      }
      // Identity-less successor frames require a new live renderer generation; same-generation recreate remains fenced.
      if (
        (typeof rendererGeneration === 'string' &&
          snapshot.publicationEpoch !== rendererGeneration) ||
        snapshot.publicationEpoch === fence.removedPublicationEpoch
      ) {
        return reject()
      }
      return true
    })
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
    for (const worktreeId of blockedRecreatedWorktreeIds) {
      tracker.markNext(worktreeId, this.mobileSessionTabsByWorktree.has(worktreeId))
    }
    // Renderers omit unchanged snapshots; keep them live unless accepted state is missing or preserved runtime rows went stale, then request republish.
    for (const worktreeId of unchangedWorktreeIds ?? []) {
      const existing = this.mobileSessionTabsByWorktree.get(worktreeId)
      const accepted = this.acceptedRendererMobileSnapshotByWorktree.get(worktreeId)
      if (existing) {
        tracker.markNext(worktreeId, true)
      }
      // Do not request republish for fenced frames; every sync would request another equally fenced frame.
      if (!existing && this.removedMobileSessionWorktreeIds.get(worktreeId)?.rejectedPublication) {
        tracker.markNext(worktreeId, false)
        continue
      }
      if (
        existing &&
        accepted &&
        (existing.publicationEpoch === accepted.publicationEpoch ||
          existing.publicationEpoch.startsWith(`${accepted.publicationEpoch}:headless-merge:`)) &&
        existing.tabs.length >= accepted.rendererTabCount &&
        (existing.tabs.length === accepted.rendererTabCount ||
          !this.storedMobileSnapshotHasStalePreservedTab(
            existing,
            accepted.rendererTabIdentityKeys
          ))
      ) {
        continue
      }
      if (!incomingWorktreeIds?.has(worktreeId)) {
        resyncWorktreeIds.add(worktreeId)
      }
      // Clear accepted pairs before republish or the still-retained accept gate rejects its frame.
      deleteAccepted(worktreeId)
    }
    const getPublishedSnapshot = createPublishedSnapshotLookup(publishedSnapshots)
    for (const frame of acceptedSnapshots) {
      const existing = this.mobileSessionTabsByWorktree.get(frame.worktree)
      tracker.markNext(frame.worktree, existing !== undefined)
      // Order renderer frames by their own accepted pair; main-local version bumps must not reject newer renderer revisions.
      const accepted = this.acceptedRendererMobileSnapshotByWorktree.get(frame.worktree)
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
        deleteAccepted(frame.worktree)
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
      const titlePublisher = buildRendererTitlePublisher(
        this.authoritativeWindowId,
        rendererGeneration,
        getPublishedSnapshot(snapshot.worktree)
      )
      this.acceptedRendererMobileSnapshotByWorktree.set(snapshot.worktree, {
        publicationEpoch: snapshot.publicationEpoch,
        rendererVersion: snapshot.snapshotVersion,
        rendererTabCount: fencedSnapshot.tabs.length,
        rendererTabIdentityKeys: new Set(
          fencedSnapshot.tabs.flatMap((tab) => getMobileSessionSnapshotTabIdentityKeys(tab))
        ),
        ...(snapshot.worktreeInstanceId !== undefined
          ? { worktreeInstanceId: snapshot.worktreeInstanceId }
          : {}),
        ...(snapshot.browserPageInventory !== undefined
          ? { browserPageInventory: snapshot.browserPageInventory }
          : {}),
        ...(titlePublisher ? { titlePublisher } : {})
      })
    }
    if (tracker.hasUnretainedWorktrees()) {
      for (const [worktreeId, existing] of Array.from(this.mobileSessionTabsByWorktree)) {
        // The window's graph names only its own workspaces; a teammate's is not its to drop.
        if (!tracker.nextWorktrees.has(worktreeId) && windowOwns(worktreeId)) {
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
            this.mobileSessionTabsByWorktree.delete(worktreeId)
            this.mobileSessionTabsAgentStatusHeartbeat.removeWorktree(worktreeId)
            deleteAccepted(worktreeId)
            // Cancel pending notices so an old snapshot cannot follow the removal frame.
            this.cancelScheduledMobileSessionTabsChanged(worktreeId)
            this.notifyMobileSessionTabsRemoved(worktreeId)
          }
        }
      }
    }
    return tracker.collectChangedWorktrees()
  }
}
