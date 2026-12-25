import { withOwnSurfacesOnly } from '../person/teammate-workspace-surfaces'
import { windowOwns } from '../person/person-workspace-target'
import { SavedConversationTitlePublisher } from '../chat/saved-conversation-title-publication'
import { reconcileChatTabIdentities } from '../chat/agent-session-tab-identity'
import { placeBotHomeInSnapshot, tabListHomeSessionId } from '../chat/bot-home-snapshot'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { preserveTerminalRetirementProofs } from '../../terminal/surface/mobile-session-terminal-retirement-proof'
import {
  recordClosedTerminalTabs,
  recordLastTerminalTabs
} from '../terminal-retirement/closed-terminal-tab-records'
import { ClosedTabReasonPublisher } from '../terminal-retirement/closed-tab-reason-publication'
import { stampMobileSnapshotVersion } from '../publication/mobile-session-snapshot-version'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import {
  NonMainSnapshotKeyCache,
  reconcileUnretainedMobileWorktrees
} from './non-main-snapshot-keys'
import {
  headlessMobileSnapshotContentUnchanged,
  mobileSnapshotIdentityUnchanged
} from '../publication/mobile-session-snapshot-equality'
import * as syncTracker from './mobile-session-sync-tracker'
import type { RendererRetiredTerminalTabs } from './renderer-retired-terminal-tabs'
import { OrcaRuntimeWithWriteOrchestrationPointerPty } from '../../orchestration/terminal-authority/write-orchestration-pointer-pty'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { withAcceptedBrowserPageInventory } from '../inventory/mobile-session-inventory-base'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getMobileSessionSnapshotTabIdentityKeys } from '../../session-lifecycle/projection/mobile-session-tab-merge'
import { absorbHeadlessStructuredAliasSnapshots } from './mobile-session-structured-alias-merge'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'

export abstract class OrcaRuntimeWithSyncMobileSessionTabs extends OrcaRuntimeWithWriteOrchestrationPointerPty {
  protected abstract readonly rendererRetiredTerminalTabs: RendererRetiredTerminalTabs
  protected readonly savedConversationTitles = new SavedConversationTitlePublisher({
    getStore: () => this.store,
    tryGetHostId: (workspaceId) => this.tryGetWorkspaceSessionHostIdForWorktree(workspaceId),
    peekWorktrees: () => this.resolvedWorktrees.peek()?.worktrees,
    getSnapshots: () => this.mobileSessionTabsByWorktree,
    storeSnapshot: (workspaceId, snapshot) =>
      this.storeMobileSessionSnapshot(workspaceId, snapshot),
    emitSnapshot: (snapshot) => this.emitMobileSessionTabsSnapshot(snapshot)
  })
  protected readonly closedTabReasons = new ClosedTabReasonPublisher({
    getStore: () => this.store,
    getSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    getSnapshots: () => this.mobileSessionTabsByWorktree,
    storeSnapshot: (worktreeId, snapshot) => this.storeMobileSessionSnapshot(worktreeId, snapshot),
    schedule: (worktreeId) => this.sessionTabsPublication.schedule(worktreeId)
  })
  private readonly nonMainSnapshotKeys = new NonMainSnapshotKeyCache()

  storeMobileSessionSnapshot(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    projectedOrder?: MainSessionTabRows
  ): RuntimeMobileSessionTabsSnapshot {
    this.activeScopedTitleAuthority?.record(worktreeId)
    const existing = this.mobileSessionTabsByWorktree.get(worktreeId)
    snapshot = reconcileChatTabIdentities(snapshot, existing)
    // Only a windowless host places Home; an attached window's own placer already did, and main-owned layouts are not yet covered.
    // A teammate's own workspace has no window placer and places its reader's Home.
    const homeSessionId =
      startedMainTerminalSurfaces(this) !== null ||
      (windowOwns(worktreeId) && this.hasAuthoritativeWindow())
        ? null
        : tabListHomeSessionId(this.store, worktreeId)
    if (homeSessionId) {
      snapshot = placeBotHomeInSnapshot(
        snapshot,
        homeSessionId,
        getStructuredAgentSessionHost()?.getSessionTabId(homeSessionId) ?? null
      )
    }

    const merged =
      startedMainTerminalSurfaces(this)?.withMainOrder(snapshot, projectedOrder) ?? snapshot
    // Main-order-only rebuilds are no-ops unless occupant/publication/retirement evidence changed.
    if (
      existing &&
      mobileSnapshotIdentityUnchanged(existing, snapshot) &&
      headlessMobileSnapshotContentUnchanged(existing, merged) &&
      !headlessMobileSnapshotContentUnchanged(snapshot, merged)
    ) {
      this.savedConversationTitles.snapshotStored(worktreeId, existing)
      return existing
    }
    snapshot = merged

    // Rule 4: a list shows only its own terminals and pages, whichever projection made it.
    snapshot = withOwnSurfacesOnly(snapshot, this.ptysById, this)
    snapshot = preserveTerminalRetirementProofs(snapshot, existing)
    snapshot = recordLastTerminalTabs(snapshot, existing)
    snapshot = recordClosedTerminalTabs(snapshot, existing, {
      session: () => this.getWorkspaceSessionForWorktree(worktreeId),
      ptyExited: (ptyId) => this.getPtyLivenessVerdict(ptyId)?.status === 'exited'
    })
    const stamped = stampMobileSnapshotVersion(snapshot, existing)
    this.mobileSessionTabsByWorktree.set(worktreeId, stamped)
    this.savedConversationTitles.snapshotStored(worktreeId, stamped)
    return stamped
  }

  // Returns the worktrees whose stored snapshot object changed during this
  // sync, so the caller can fan out only actually-changed worktrees.
  protected syncMobileSessionTabs(
    snapshots: RuntimeMobileSessionTabsPublication[] | undefined,
    unchangedWorktreeIds?: string[],
    resyncWorktreeIds = new Set<string>(),
    rendererGeneration?: string | null,
    publishedSnapshots?: RuntimeMobileSessionTabsPublication[],
    onTitleAuthorityMutated?: (worktreeId: string) => void,
    absorbedAliases?: Map<string, string[]>,
    publisherWindowId: number | null = this.authoritativeWindowId
  ): Set<string> {
    const changedWorktreeIds = new Set<string>()
    if (snapshots === undefined) {
      return changedWorktreeIds
    }
    const isOwnedByOtherLiveWindow = (worktreeId: string): boolean =>
      syncTracker.isAcceptedSnapshotOwnedByOtherLiveWindow(
        this.acceptedRendererMobileSnapshotByWorktree,
        worktreeId,
        publisherWindowId,
        (id) => (this.graphAuthority.publishers.get(id)?.status ?? 'unavailable') !== 'unavailable'
      )
    // Immutable snapshots and the accept gate make reference identity detect actual changes without rebroadcasting unchanged resends.
    const deleteAccepted = (worktreeId: string): void => {
      onTitleAuthorityMutated?.(worktreeId)
      this.acceptedRendererMobileSnapshotByWorktree.delete(worktreeId)
    }
    const retireWorktree = (worktreeId: string, notify = true): void => {
      onTitleAuthorityMutated?.(worktreeId)
      this.mobileSessionTabsByWorktree.delete(worktreeId)
      this.mobileSessionTabsAgentStatusHeartbeat.removeWorktree(worktreeId)
      deleteAccepted(worktreeId)
      this.sessionTabsPublication.cancelScheduled(worktreeId)
      if (notify) {
        this.notifyMobileSessionTabsRemoved(worktreeId)
      }
    }
    const { acceptedSnapshots, blockedRecreatedWorktreeIds } =
      syncTracker.filterAcceptedMobileSessionSnapshots({
        snapshots,
        removedFences: this.removedMobileSessionWorktreeIds,
        getWorktreeMeta: (worktreeId) => this.store?.getWorktreeMeta(worktreeId),
        rendererGeneration
      })
    const tracker = new syncTracker.MobileSessionSyncTracker(this.mobileSessionTabsByWorktree)
    if (this.pairedRendererTerminals.ptyIds.size > 0) {
      for (const ptyId of this.pairedRendererTerminals.ptyIds) {
        const pty = this.ptysById.get(ptyId)
        if (pty) {
          tracker.recordBefore(pty.worktreeId)
        }
      }
      this.pairedRendererTerminals.restoreLive(null, {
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
    const mainOwned = startedMainTerminalSurfaces(this)?.ownedWorkspaces() ?? null
    const mainWrites = mainOwned ? (worktreeId: string) => mainOwned.has(worktreeId) : () => false
    // Track only non-main-owned stored keys when main owns layouts, avoiding an O(N) Set copy on every sync.
    if (!mainOwned) {
      tracker.markMainWritten(mainWrites)
    }
    // Renderers omit unchanged snapshots; keep them live unless accepted state is missing or preserved runtime rows went stale, then request republish.
    syncTracker.reconcileUnchangedMobileWorktrees({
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
        this.headlessTabPreservation.hasStaleTab(stored, keys),
      deleteAccepted
    })
    const getPublishedSnapshot = syncTracker.createPublishedSnapshotLookup(publishedSnapshots)
    for (const frame of acceptedSnapshots) {
      const existing = this.mobileSessionTabsByWorktree.get(frame.worktree)
      tracker.markNext(frame.worktree, existing !== undefined)
      // Order renderer frames by their own accepted pair; main-local version bumps must not reject newer renderer revisions.
      const accepted = this.acceptedRendererMobileSnapshotByWorktree.get(frame.worktree)
      if (
        syncTracker.shouldSkipAcceptedRendererFrame(frame, existing, accepted, (stored, keys) =>
          this.headlessTabPreservation.hasStaleTab(stored, keys)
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
      const fencedSnapshot = this.sessionSurfaceMembership.fenceSnapshot(launchDraftFencedSnapshot)
      this.rendererRetiredTerminalTabs.releaseOwnership(fencedSnapshot, existing)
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
        this.clientSessionTabSelections.migrateWorktree(aliasId, snapshot.worktree)
        retireWorktree(aliasId, false)
      }
      const nextSnapshot = this.headlessTabPreservation.merge(fencedSnapshot, absorbed.existing)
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
      if (absorbed.absorbedWorktreeIds.length > 0) {
        absorbedAliases?.set(snapshot.worktree, absorbed.absorbedWorktreeIds)
      }
      if (!existing) {
        tracker.noteInserted()
      }
      onTitleAuthorityMutated?.(snapshot.worktree)
      this.acceptedRendererMobileSnapshotByWorktree.set(
        snapshot.worktree,
        syncTracker.buildAcceptedRendererMobileSnapshot({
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
    const unretainedEntries = mainOwned
      ? this.nonMainSnapshotKeys.collectUnretained(
          this.mobileSessionTabsByWorktree,
          mainOwned,
          tracker.nextWorktrees
        )
      : tracker.hasUnretainedWorktrees()
        ? Array.from(this.mobileSessionTabsByWorktree)
        : null
    reconcileUnretainedMobileWorktrees({
      unretainedEntries,
      nextWorktrees: tracker.nextWorktrees,
      // The window's graph names only its own workspaces; neither another live window's nor a teammate's is its to drop.
      isOwnedByOtherLiveWindow: (worktreeId) =>
        isOwnedByOtherLiveWindow(worktreeId) || !windowOwns(worktreeId),
      buildPreserved: (existing) => this.headlessTabPreservation.buildSnapshot(existing),
      isPreservedNoOp: syncTracker.isPreservedMobileSnapshotNoOp,
      recordBefore: (worktreeId) => tracker.recordBefore(worktreeId),
      storeSnapshot: (worktreeId, snapshot) =>
        this.storeMobileSessionSnapshot(worktreeId, snapshot),
      deleteAccepted,
      retireWorktree
    })
    return tracker.collectChangedWorktrees()
  }
}
