import type {
  RuntimeMobileSessionTabsRemovedResult,
  RuntimeMobileSessionTabsResult
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { markStructuredAgentSessionLaunchesPublished } from '../../lib/agent-session/launch/structured-agent-session-launch-publication'
import type { WorktreeRuntimeOwnerState } from '../../lib/workspace/ownership/worktree-runtime-owner-state'
import { getExecutionHostIdForWorktree } from '../../lib/workspace/ownership/worktree-runtime-owner'
import {
  isCurrentTabWindowWorkspace,
  isWorkspaceOwnedByThisWindow
} from '../../lib/workspace/ownership/window-ownership-client'
import {
  applyWebSessionTabsSnapshotWithContext,
  syncDrawnWebSessionTabsSnapshotLedgers
} from '../web-session-tabs-sync/snapshots/apply-snapshot'
import { publishPresentationRecords } from '../web-session-tabs-sync/snapshots/presentation-record-drafts'
import { applyWebSessionTabsStorePatch } from '../web-session-tabs-sync/snapshots/store-patch'
import { receivedAgentSenderPublications } from '../web-session-tabs-sync/tracking/received-agent-sender-publications'
import type {
  WebSessionTabsBatchContext,
  WebSessionTabsSyncState
} from '../web-session-tabs-sync/state'
import {
  admitRetiredValueUnderAuthority,
  noteRetiredValue,
  sameSessionTabsPublicationLineage
} from '../web-session-tabs-sync/tracking/publisher-identity-fences'
import {
  hasMissingAgentSessionTab,
  isKnownStructuredSessionWorktree,
  isVersionOnlyStructuredSessionRepeat
} from '../native-chat/local-sessions/local-structured-session-tab-retirement'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../store/workspaces/catalog/workspace-record-fields'
import {
  localStructuredSessionEpochHistoryByWorktree,
  localStructuredSessionVersionByWorktree
} from './inventory-generation-fence'
import { forgetRetiredEpochRepairsOutside } from './retired-epoch-repair'
import { projectLocalStructuredSessionTabs } from './snapshot-projection'
import {
  hostSnapshotAffirmsAgentSessions,
  hostSnapshotAffirmsWorktreeContents
} from '../../../../shared/remote-runtime/session-graph/host-session-snapshot-authority'
import { retireAbsentStructuredAgentSessionLaunchCancellationTombstones } from '../../lib/agent-session/launch/structured-agent-session-launch-registry'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  beginStructuredAgentSessionAuthoritativeInventory,
  startStructuredAgentLaunchCancellationCleanup
} from '../../lib/agent-session/launch/structured-agent-session-launch-cancellation'
import { suppressCancelledStructuredSessionTabs } from '../native-chat/tab-retirement/structured-agent-session-tab-retirement'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '../native-chat/local-sessions/local-structured-session-owner'
import { closeStructuredAgentSession } from '../native-chat/requests/structured-agent-session-close'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { useAppStore } from '../../store'
import { framesDrawWorkspace } from '../workspace-layout/frames/workspace-layout-frame-drawn-workspaces'
import { drawnChatLabelChanges, type DrawnChatLabel } from './frame-drawn-chat-tabs'

/** The host saying it no longer publishes this worktree at all, rather than publishing an empty one. */
function isWorktreeRetraction(
  snapshot: RuntimeMobileSessionTabsResult
): snapshot is RuntimeMobileSessionTabsRemovedResult {
  return (snapshot as Partial<RuntimeMobileSessionTabsRemovedResult>).removed === true
}

export type StructuredSessionSnapshotApplyOptions = {
  /** Authority census replies answer a just-issued listAll, so exempt them from retired-epoch fencing of delayed dead-generation stream frames. */
  authoritative?: boolean
  /** Re-applies a publication at the version already applied: the window removed a chat early. */
  reacceptCurrentVersion?: boolean
  /** Sequence allocated when the inventory request began, before a close can race its reply. */
  authoritativeInventory?: number
  /** Called for each snapshot the retired-epoch fence rejects; the repair lane listens here. */
  onRetiredEpochDrop?: (worktreeId: string, publicationEpoch: string) => void
  /** Collects accepted publications so lifecycle listeners run after the store patch settles. */
  onAcceptedAgentSession?: (worktreeId: string, sessionId: string) => void
  /** Workspaces main's frames draw: the listing writes none of their tabs, only collects labels. */
  framesDraw?: (worktreeId: string) => boolean
  /** Collects host titles for drawn chat tabs, applied as content after the store patch. */
  onDrawnChatLabel?: (change: DrawnChatLabel) => void
  /** Stream frames: one that repeats the last applied frame at a newer version only advances the cursor. */
  skipVersionOnlyRepeats?: boolean
}

export function applyStructuredSessionTabSnapshots(
  snapshots: readonly RuntimeMobileSessionTabsResult[],
  owner = LOCAL_STRUCTURED_SESSION_OWNER,
  options: StructuredSessionSnapshotApplyOptions = {}
): void {
  const acceptedAgentSessions: { worktreeId: string; sessionId: string }[] = []
  const drawnChatLabels: DrawnChatLabel[] = []
  const settleStructuredSessionMirror = applyWebSessionTabsStorePatch(
    (state, changedAgentPaneKeys) =>
      applyLocalStructuredSessionTabSnapshots(
        state,
        snapshots,
        owner,
        undefined,
        {
          ...options,
          onAcceptedAgentSession: (worktreeId, sessionId) => {
            acceptedAgentSessions.push({ worktreeId, sessionId })
            options.onAcceptedAgentSession?.(worktreeId, sessionId)
          },
          // Switch point: main places the listed chats' tabs; its frames draw them.
          framesDraw: ORCA_LAYOUT_OWNER_IS_MAIN ? framesDrawWorkspace(state) : undefined,
          onDrawnChatLabel: (change) => drawnChatLabels.push(change)
        },
        changedAgentPaneKeys
      ),
    { frames: [] },
    undefined,
    false,
    snapshots.map(({ worktree }) => worktree)
  )
  settleStructuredSessionMirror()
  const { setTabLabel } = useAppStore.getState()
  for (const { tabId, label } of drawnChatLabels) {
    setTabLabel(tabId, label)
  }
  markStructuredAgentSessionLaunchesPublished(LOCAL_EXECUTION_HOST_ID, acceptedAgentSessions)
  if (options.authoritative) {
    startStructuredAgentLaunchCancellationCleanup(LOCAL_EXECUTION_HOST_ID, (sessionId) =>
      closeStructuredAgentSession({ kind: 'local' }, sessionId)
    )
  }
  // A chat missing from an inventory that cannot list chats is not proof the host dropped it.
  if (options.authoritative && snapshots.every(hostSnapshotAffirmsAgentSessions)) {
    retireAbsentStructuredAgentSessionLaunchCancellationTombstones(
      new Set(
        snapshots.flatMap((snapshot) =>
          snapshot.tabs.filter((tab) => tab.type === 'agent-session').map((tab) => tab.sessionId)
        )
      ),
      options.authoritativeInventory ?? beginStructuredAgentSessionAuthoritativeInventory(),
      LOCAL_EXECUTION_HOST_ID
    )
  }
}

export function applyLocalStructuredSessionTabSnapshots<
  State extends WebSessionTabsSyncState & WorktreeRuntimeOwnerState
>(
  state: State,
  snapshots: readonly RuntimeMobileSessionTabsResult[],
  owner = LOCAL_STRUCTURED_SESSION_OWNER,
  now = Date.now(),
  options: StructuredSessionSnapshotApplyOptions = {},
  changedAgentPaneKeys?: Set<string>
): State {
  let next = state
  let working: State | null = null
  let batchContext: WebSessionTabsBatchContext | undefined
  let mergedPatch: Partial<WebSessionTabsSyncState> = {}
  let patchApplied = false
  let registriesGrew = false
  // Received sender scopes apply before any tab check below can drop their frame.
  const received = next.agentSenderPublicationsByHost ?? {}
  const publications = receivedAgentSenderPublications(received, 'local', snapshots)
  if (publications !== received) {
    next = { ...next, agentSenderPublicationsByHost: publications }
  }
  for (const snapshot of snapshots) {
    const current = working ?? next
    // Local inventory must not rewrite paired/SSH panes; execution hosts own their tabs.
    if (getExecutionHostIdForWorktree(current, snapshot.worktree) !== 'local') {
      continue
    }
    // When main owns layout, skip workspaces owned by another window so we never re-inject their tabs here.
    const ownedHere = isWorkspaceOwnedByThisWindow(snapshot.worktree, LOCAL_EXECUTION_HOST_ID)
    const inTabWindowHere =
      !ownedHere && isCurrentTabWindowWorkspace(snapshot.worktree, LOCAL_EXECUTION_HOST_ID)
    if (ORCA_LAYOUT_OWNER_IS_MAIN && !ownedHere && !inTabWindowHere) {
      continue
    }
    // Forced none-epoch placeholders prove no absence: neither apply nor record, which would retire the renderer epoch. Retain cursor to fence genuinely stale frames.
    if (!hostSnapshotAffirmsWorktreeContents(snapshot)) {
      continue
    }
    const prior = localStructuredSessionVersionByWorktree.get(snapshot.worktree)
    const sharesLineage = Boolean(
      prior && sameSessionTabsPublicationLineage(prior.publicationEpoch, snapshot.publicationEpoch)
    )
    const epochHistory = localStructuredSessionEpochHistoryByWorktree.get(snapshot.worktree)
    // Retired epochs can belong to live returning publishers after retraction/headless takeover. They inherit current worktree epoch, so rejection needs authoritative repair rather than assuming death.
    if (
      !sharesLineage &&
      !admitRetiredValueUnderAuthority(
        epochHistory,
        snapshot.publicationEpoch,
        options.authoritative === true
      )
    ) {
      options.onRetiredEpochDrop?.(snapshot.worktree, snapshot.publicationEpoch)
      registriesGrew = true
      continue
    }
    const sameVersion =
      prior !== undefined && sharesLineage && snapshot.snapshotVersion === prior.snapshotVersion
    if (
      prior &&
      sharesLineage &&
      (snapshot.snapshotVersion < prior.snapshotVersion ||
        (sameVersion && !options.reacceptCurrentVersion && options.authoritative !== true))
    ) {
      continue
    }
    const effectiveSnapshot = suppressCancelledStructuredSessionTabs(snapshot, { kind: 'local' })
    const drawn = inTabWindowHere || options.framesDraw?.(snapshot.worktree) === true
    const existingTabs = current.unifiedTabsByWorktree[snapshot.worktree]
    if (
      sameVersion &&
      !options.reacceptCurrentVersion &&
      (drawn || !hasMissingAgentSessionTab(existingTabs, effectiveSnapshot.tabs))
    ) {
      continue
    }
    for (const tab of effectiveSnapshot.tabs) {
      if (tab.type === 'agent-session') {
        options.onAcceptedAgentSession?.(snapshot.worktree, tab.sessionId)
      }
    }
    const versionOnlyRepeat =
      options.skipVersionOnlyRepeats === true &&
      isVersionOnlyStructuredSessionRepeat(prior, effectiveSnapshot, existingTabs, drawn)
    if (!versionOnlyRepeat) {
      const projected = projectLocalStructuredSessionTabs(effectiveSnapshot)
      const applyOptions = {
        contentScope: 'agent-session' as const,
        preserveLocalLayout: true,
        ...(drawn && ORCA_LAYOUT_OWNER_IS_MAIN ? { preserveFocusIntent: true } : {}),
        terminalPtyMode: 'local' as const
      }
      if (drawn) {
        // Frames draw drawn workspaces and consume pending focus intents when the tab arrives.
        syncDrawnWebSessionTabsSnapshotLedgers(current, projected, owner, now, applyOptions)
        // Main's frames own this workspace's tabs, so the patch (tab structure only here) is dropped.
        for (const change of drawnChatLabelChanges(
          current.unifiedTabsByWorktree[snapshot.worktree] ?? [],
          effectiveSnapshot
        )) {
          options.onDrawnChatLabel?.(change)
        }
      } else {
        working ??= { ...next }
        batchContext ??= { changedAgentPaneKeys, changedRecords: new Set(), openFilesIndex: null }
        const patch = applyWebSessionTabsSnapshotWithContext(
          working,
          projected,
          owner,
          now,
          batchContext,
          applyOptions
        )
        if (patch !== working) {
          patchApplied = true
          mergedPatch = { ...mergedPatch, ...patch }
          Object.assign(working, patch)
        }
      }
    }
    if (isWorktreeRetraction(effectiveSnapshot)) {
      // Retraction removes rows but is not a publication: recording it would retire this consumer/publisher renderer’s lifetime epoch. Retain version cursor against pre-close replies; rebuilt entries mint fresh epochs. Preserve retired tombstones but clear current so the next lineage cannot retire our lifetime epoch one cycle later. Clearing all history would admit dead-epoch stragglers across lineages.
      const history = localStructuredSessionEpochHistoryByWorktree.get(snapshot.worktree)
      if (history) {
        localStructuredSessionEpochHistoryByWorktree.set(snapshot.worktree, {
          current: null,
          retired: history.retired
        })
      }
      if (prior?.applied) {
        localStructuredSessionVersionByWorktree.set(snapshot.worktree, {
          publicationEpoch: prior.publicationEpoch,
          snapshotVersion: prior.snapshotVersion
        })
      }
      continue
    }
    registriesGrew ||= !prior
    localStructuredSessionVersionByWorktree.set(snapshot.worktree, {
      publicationEpoch: snapshot.publicationEpoch,
      snapshotVersion: snapshot.snapshotVersion,
      ...(options.skipVersionOnlyRepeats && !drawn ? { applied: effectiveSnapshot } : {})
    })
    localStructuredSessionEpochHistoryByWorktree.set(
      snapshot.worktree,
      noteRetiredValue(epochHistory, snapshot.publicationEpoch, 8)
    )
  }
  if (working && batchContext && (patchApplied || batchContext.changedRecords.size > 0)) {
    publishPresentationRecords(batchContext, mergedPatch)
    next = { ...working, ...mergedPatch }
  }
  releaseCursorsOfRemovedWorktrees(next, registriesGrew)
  return next
}

let sweptMembership: readonly unknown[] = []

// Deleted worktrees must release publisher cursors instead of retaining them for renderer lifetime.
// Sweep only when membership or the registries changed: unchanged ones leave nothing to release.
function releaseCursorsOfRemovedWorktrees(
  state: WebSessionTabsSyncState & WorktreeRuntimeOwnerState,
  registriesGrew: boolean
): void {
  const membership = [
    state.unifiedTabsByWorktree,
    selectWorktreesByRepo(state),
    selectDetectedWorktreesByRepo(state),
    selectFolderWorkspaces(state)
  ]
  if (!registriesGrew && membership.every((input, index) => input === sweptMembership[index])) {
    return
  }
  sweptMembership = membership
  const isKnown = isKnownStructuredSessionWorktree(state)
  for (const worktreeId of localStructuredSessionVersionByWorktree.keys()) {
    if (!isKnown(worktreeId)) {
      localStructuredSessionVersionByWorktree.delete(worktreeId)
      localStructuredSessionEpochHistoryByWorktree.delete(worktreeId)
    }
  }
  forgetRetiredEpochRepairsOutside(isKnown)
}
