import { reconcileChatTabIdentities } from '../chat/agent-session-tab-identity'
import { botHomeSessionId, placeBotHomeInSnapshot } from '../chat/bot-home-snapshot'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { preserveTerminalRetirementProofs } from '../../terminal/surface/mobile-session-terminal-retirement-proof'
import { stampMobileSnapshotVersion } from '../publication/mobile-session-snapshot-version'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import {
  headlessMobileSnapshotContentUnchanged,
  mobileSnapshotIdentityUnchanged,
  mobileSnapshotInventoryOnlyChanged
} from '../publication/mobile-session-snapshot-equality'
import type { OrcaRuntimeWithMergePreservedHeadlessMobileSessionTabs as MergePreservedHeadlessMobileSessionTabsMethods } from './mobile-session-preservation'
import type { OrcaRuntimeWithStoredMobileSnapshotHasStalePreservedTab as StoredMobileSnapshotHasStalePreservedTabMethods } from './mobile-session-publication-preservation'
import { OrcaRuntimeWithWriteOrchestrationPointerPty } from '../../orchestration/terminal-authority/write-orchestration-pointer-pty'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { indexPublishedSnapshotsByWorktree } from './mobile-session-reconciliation-core'
import {
  applyOffMainMobileSessionOutcome,
  prepareOffMainMobileSessionTabsBatch,
  reconcileUnchangedMobileSessionWorktrees,
  type PreparedMobileSessionTabsBatch
} from './mobile-session-reconciliation-batch'
import {
  filterAcceptedMobileSessionSnapshots,
  reconcileAbsentMobileSessionWorktrees,
  reconcileSingleMobileSessionFrameInProcess
} from './mobile-session-reconciliation-helpers'

export abstract class OrcaRuntimeWithSyncMobileSessionTabs extends OrcaRuntimeWithWriteOrchestrationPointerPty {
  storeMobileSessionSnapshot(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot {
    const existing = this.mobileSessionTabsByWorktree.get(worktreeId)
    snapshot = reconcileChatTabIdentities(snapshot, existing)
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

  protected abstract collectPreservedHeadlessMobileSessionTabs(
    ...args: Parameters<
      StoredMobileSnapshotHasStalePreservedTabMethods['collectPreservedHeadlessMobileSessionTabs']
    >
  ): ReturnType<
    StoredMobileSnapshotHasStalePreservedTabMethods['collectPreservedHeadlessMobileSessionTabs']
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

  protected prepareMobileSessionTabsBatch(
    windowId: number,
    snapshots: readonly RuntimeMobileSessionTabsPublication[] | undefined,
    publishedSnapshots: readonly RuntimeMobileSessionTabsPublication[] | undefined,
    rendererGeneration?: string | null
  ): Promise<PreparedMobileSessionTabsBatch | undefined> {
    return prepareOffMainMobileSessionTabsBatch(
      {
        mobileSessionTabsByWorktree: this.mobileSessionTabsByWorktree,
        acceptedRendererMobileSnapshotByWorktree: this.acceptedRendererMobileSnapshotByWorktree,
        removedMobileSessionWorktreeIds: this.removedMobileSessionWorktreeIds,
        terminalTopologyRevisionByRepoId: this.terminalTopologyRevisionByRepoId,
        hasDraftResolutions: this.nativeChatDraftResolutions.hasAny(),
        getWorkspaceSessionForWorktree: (id) => this.getWorkspaceSessionForWorktree(id),
        collectPreservedTabs: (existing, incoming) =>
          this.collectPreservedHeadlessMobileSessionTabs(existing, incoming),
        hasStalePreservedTab: (existing, keys) =>
          this.storedMobileSnapshotHasStalePreservedTab(existing, keys)
      },
      windowId,
      snapshots,
      publishedSnapshots,
      rendererGeneration
    )
  }

  protected releasePreparedMobileSessionTabsBatch(
    preparedBatch: PreparedMobileSessionTabsBatch | undefined
  ): void {
    if (preparedBatch) {
      this.mobileSessionTabsByWorktree.endMutationTracking(preparedBatch.dirtyTracker)
    }
  }

  protected syncMobileSessionTabs(
    snapshots: RuntimeMobileSessionTabsPublication[] | undefined,
    unchangedWorktreeIds?: string[],
    resyncWorktreeIds = new Set<string>(),
    rendererGeneration?: string | null,
    publishedSnapshots?: RuntimeMobileSessionTabsPublication[],
    preparedBatch?: PreparedMobileSessionTabsBatch
  ): Set<string> {
    const changedWorktreeIds = new Set<string>()
    if (snapshots === undefined) {
      this.releasePreparedMobileSessionTabsBatch(preparedBatch)
      return changedWorktreeIds
    }
    const blockedRecreatedWorktreeIds = new Set<string>()
    const acceptedSnapshots = filterAcceptedMobileSessionSnapshots(
      snapshots,
      this.removedMobileSessionWorktreeIds,
      this.store ? (id) => this.store?.getWorktreeMeta(id) : undefined,
      rendererGeneration,
      blockedRecreatedWorktreeIds
    )
    const before = new Map(this.mobileSessionTabsByWorktree)
    this.restoreLivePairedRendererSessionOwnedMobileTerminals(null, {
      missingSnapshotOnly: true,
      notify: false
    })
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
    for (const [worktreeId, workspaceSession] of worktreeSessionsToHydrate) {
      this.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, {
        allowAttachedWindow: true,
        onlyRuntimeOwnedTerminals: true,
        ...(workspaceSession ? { runtimeOwnedTerminalCandidateKnown: true, workspaceSession } : {})
      })
    }
    this.releasePreparedMobileSessionTabsBatch(preparedBatch)

    const nextWorktrees = new Set<string>(blockedRecreatedWorktreeIds)
    const incomingWorktreeIds = new Set(acceptedSnapshots.map((snapshot) => snapshot.worktree))
    reconcileUnchangedMobileSessionWorktrees(
      {
        mobileSessionTabsByWorktree: this.mobileSessionTabsByWorktree,
        acceptedRendererMobileSnapshotByWorktree: this.acceptedRendererMobileSnapshotByWorktree,
        removedMobileSessionWorktreeIds: this.removedMobileSessionWorktreeIds,
        hasStalePreservedTab: (existing, keys) =>
          this.storedMobileSnapshotHasStalePreservedTab(existing, keys)
      },
      unchangedWorktreeIds,
      incomingWorktreeIds,
      nextWorktrees,
      resyncWorktreeIds
    )

    const includeTitlePublisher =
      this.authoritativeWindowId !== null &&
      this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID &&
      typeof rendererGeneration === 'string'
    let publishedByWorktree: Map<string, RuntimeMobileSessionTabsPublication> | undefined
    const batchUsable =
      preparedBatch !== undefined &&
      !preparedBatch.dirtyTracker.all &&
      preparedBatch.includeTitlePublisher === includeTitlePublisher
    const applyOutcomeHost = batchUsable
      ? {
          authoritativeWindowId: this.authoritativeWindowId,
          mobileSessionTabsByWorktree: this.mobileSessionTabsByWorktree,
          acceptedRendererMobileSnapshotByWorktree: this.acceptedRendererMobileSnapshotByWorktree,
          releaseRetiredTabs: (
            incoming: RuntimeMobileSessionTabsSnapshot,
            prior: RuntimeMobileSessionTabsSnapshot
          ) => this.releaseRuntimeSessionOwnershipForRendererRetiredTabs(incoming, prior),
          storeSnapshot: (id: string, snap: RuntimeMobileSessionTabsSnapshot) =>
            this.storeMobileSessionSnapshot(id, snap)
        }
      : undefined

    for (const frame of acceptedSnapshots) {
      nextWorktrees.add(frame.worktree)
      const existing = this.mobileSessionTabsByWorktree.get(frame.worktree)
      const outcome =
        batchUsable &&
        !preparedBatch.deferredMainWorktrees.has(frame.worktree) &&
        !preparedBatch.dirtyTracker.keys.has(frame.worktree)
          ? preparedBatch.outcomesByWorktree.get(frame.worktree)
          : undefined
      if (outcome && applyOutcomeHost) {
        applyOffMainMobileSessionOutcome(
          applyOutcomeHost,
          outcome,
          preparedBatch!,
          existing,
          resyncWorktreeIds,
          includeTitlePublisher,
          rendererGeneration
        )
        continue
      }
      if (includeTitlePublisher && !publishedByWorktree) {
        publishedByWorktree = indexPublishedSnapshotsByWorktree(publishedSnapshots)
      }
      reconcileSingleMobileSessionFrameInProcess(
        {
          authoritativeWindowId: this.authoritativeWindowId,
          acceptedRendererMobileSnapshotByWorktree: this.acceptedRendererMobileSnapshotByWorktree,
          hasStalePreservedTab: (snap, keys) =>
            this.storedMobileSnapshotHasStalePreservedTab(snap, keys),
          reconcileAndFence: (snap) => {
            this.nativeChatDraftResolutions.reconcile(snap)
            return this.applyMobileSessionRetirementFences(
              this.nativeChatDraftResolutions.applyFence(snap)
            )
          },
          releaseRetiredTabs: (incoming, prior) =>
            this.releaseRuntimeSessionOwnershipForRendererRetiredTabs(incoming, prior),
          mergePreserved: (incoming, prior) =>
            this.mergePreservedHeadlessMobileSessionTabs(incoming, prior),
          storeSnapshot: (id, snap) => this.storeMobileSessionSnapshot(id, snap)
        },
        frame,
        existing,
        resyncWorktreeIds,
        includeTitlePublisher,
        rendererGeneration,
        publishedByWorktree?.get(frame.worktree)
      )
    }

    reconcileAbsentMobileSessionWorktrees(
      {
        mobileSessionTabsByWorktree: this.mobileSessionTabsByWorktree,
        acceptedRendererMobileSnapshotByWorktree: this.acceptedRendererMobileSnapshotByWorktree,
        buildPreserved: (existing) => this.buildPreservedHeadlessMobileSessionSnapshot(existing),
        storeSnapshot: (id, snap) => this.storeMobileSessionSnapshot(id, snap),
        removeWorktreeHeartbeat: (id) =>
          this.mobileSessionTabsAgentStatusHeartbeat.removeWorktree(id),
        cancelScheduledChanged: (id) => this.cancelScheduledMobileSessionTabsChanged(id),
        notifyRemoved: (id) => this.notifyMobileSessionTabsRemoved(id)
      },
      nextWorktrees
    )
    for (const [worktreeId, snapshot] of this.mobileSessionTabsByWorktree) {
      const previous = before.get(worktreeId)
      if (
        previous !== snapshot &&
        (!previous || !mobileSnapshotInventoryOnlyChanged(previous, snapshot))
      ) {
        changedWorktreeIds.add(worktreeId)
      }
    }
    return changedWorktreeIds
  }
}
