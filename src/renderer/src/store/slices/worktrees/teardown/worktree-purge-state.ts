import { retireRemovedWorktreeCommitDrafts } from '@/lib/source-control/drafts/source-control-commit-draft-session'
import { forgetCombinedDiffViewsForWorktrees } from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { forgetDiffCommentFailureOwners } from '../../diff-comments/diff-comment-failure-owners'
import { forgetDisplayedPanesForWorktrees } from '@/components/sidebar/workspace-card/slots/worktree-card-slot-pane-index'
import { forgetHugeRepoWarningDismissalsForWorktrees } from '@/lib/source-control/warnings/source-control-huge-repo-warning-dismissals'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { pruneHostedReviewLinkMutationGenerations } from '../metadata/hosted-review-link-mutation'
import { collectWorktreePurgeDoomedIds } from './worktree-purge-doomed-ids'
import { createWorktreePurgeOmitters } from './worktree-purge-omitters'
import { omitSleepingAgentSessionsForWorktrees } from './sleeping-agent-session-omission'
import { removeDeleteStatesForWorktreeIds } from './worktree-delete-state'
import { omitRecordKeys } from './record-key-omission'
import { removeWorktreeVisitEntriesForTargets } from '@/lib/workspace/activation/worktree-visit-recency'
import { forgetAmbiguousOwnerWarnings } from '@/lib/workspace/ownership/ambiguous-owner-warning'
import { forgetWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import { removeWorktreeLayout } from '../../tabs/worktree-layout-lifecycle'
import {
  cancelStructuredLaunchesForWorktrees,
  releasePurgedChatSendEchoes,
  retirePurgedTabLaunches
} from './purged-structured-launch-retirement'
import { buildWorktreePurgeSurfacePatch } from './worktree-purge-surface-patch'
import { noticeRemovedUnsavedFiles } from './removed-workspace-unsaved-files'
import { mergeEditorBufferKeepRequests } from '../../editor/buffers/editor-buffer-kept'
import { buildHostTwinPurgeState } from './host-twin-worktree-purge'
import { collectHostTwinPurgeScopes } from './host-twin-purge-scopes'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { AppState } from '../../../types'
import type { WorktreePurgeTarget, WorktreePurgeTargets } from './worktree-purge-target'
import { removeWorkspaceUnreadState } from '../../workspace-attention/workspace-unread-removal'
import {
  retireDroppedFolderStamps,
  retireWorkspaceActivityStamps
} from '../session/workspace-activity-stamps'
import { selectFolderWorkspaces } from '../../../workspaces/catalog/workspace-record-fields'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'

/**
 * Builds a bulk cleanup patch and clears auxiliary warning records without requiring individual
 * terminal teardown. A host target whose id another host still publishes purges only that host's
 * attributable state; everything else purges every bucket under the id.
 */
export function buildWorktreePurgeState(
  s: AppState,
  worktreeTargets: WorktreePurgeTargets,
  changedPaneKeys?: Set<string>
): Partial<AppState> {
  const targets: WorktreePurgeTarget[] = worktreeTargets.map((target) =>
    typeof target === 'string' ? { id: target } : target
  )
  for (const target of targets) {
    retireRemovedWorktreeCommitDrafts(target.id, target.hostId)
  }
  const twinScopes = collectHostTwinPurgeScopes(s, targets)
  if (twinScopes.size === 0) {
    return buildFullWorktreePurgeState(s, targets, changedPaneKeys)
  }
  const twinIds = new Set([...twinScopes.values()].flatMap((twins) => [...twins.keys()]))
  const fullTargets = targets.filter((target) => !target.hostId || !twinIds.has(target.id))
  let patch =
    fullTargets.length > 0 ? buildFullWorktreePurgeState(s, fullTargets, changedPaneKeys) : {}
  for (const [hostId, twinHostIds] of twinScopes) {
    const twinPatch = buildHostTwinPurgeState(
      { ...s, ...patch },
      hostId,
      twinHostIds,
      changedPaneKeys
    )
    patch = {
      ...patch,
      ...twinPatch,
      editorBufferKeepRequest: mergeEditorBufferKeepRequests(
        patch.editorBufferKeepRequest,
        twinPatch.editorBufferKeepRequest
      )
    }
  }
  // Why both hosts: a paired runtime's copy writes recency and delete state under either identity.
  const hostKeys = [
    ...targets.flatMap((target) =>
      target.hostId && twinIds.has(target.id) ? [{ id: target.id, hostId: target.hostId }] : []
    ),
    ...[...twinScopes].flatMap(([hostId, twins]) => [...twins.keys()].map((id) => ({ id, hostId })))
  ]
  forgetDisplayedPanesForWorktrees(hostKeys)
  const next = { ...s, ...patch }
  return {
    ...patch,
    ...removeWorkspaceUnreadState(next, hostKeys),
    ...retireWorkspaceActivityStamps(next, hostKeys),
    lastVisitedAtByWorktreeId: removeWorktreeVisitEntriesForTargets(
      next.lastVisitedAtByWorktreeId,
      hostKeys
    ),
    deleteStateByWorktreeId: omitRecordKeys(
      next.deleteStateByWorktreeId,
      hostKeys.map((target) => composeWorktreeHostIdentity(target.hostId, target.id))
    )
  }
}

/** Drops every bucket under the targets' ids; visit recency alone stays host-scoped. */
export function buildFullWorktreePurgeState(
  s: AppState,
  normalizedTargets: readonly WorktreePurgeTarget[],
  changedPaneKeys?: Set<string>
): Partial<AppState> {
  const worktreeIdSet = new Set(normalizedTargets.map((target) => target.id))
  forgetDisplayedPanesForWorktrees(normalizedTargets.map(({ id }) => ({ id })))
  forgetCombinedDiffViewsForWorktrees(worktreeIdSet)
  forgetDiffCommentFailureOwners(worktreeIdSet)
  // Why: bulk purges bypass close actions, so provisional ownership must die before tab state does.
  const cancelledSessionIds = cancelStructuredLaunchesForWorktrees(worktreeIdSet)
  for (const worktreeId of worktreeIdSet) {
    retirePurgedTabLaunches(
      s,
      worktreeId,
      s.tabsByWorktree[worktreeId] ?? [],
      s.unifiedTabsByWorktree[worktreeId] ?? [],
      cancelledSessionIds
    )
  }
  pruneHostedReviewLinkMutationGenerations(worktreeIdSet)
  // Why: ids are repo::path, so a worktree recreated at the same path must not inherit a stale sleep.
  for (const id of worktreeIdSet) {
    forgetWorktreeSleepIntent(id)
  }
  // Why: every authoritative and explicit purge converges here, so a deleted path can't inherit stale UI state.
  forgetHugeRepoWarningDismissalsForWorktrees(worktreeIdSet)
  forgetAmbiguousOwnerWarnings(worktreeIdSet)

  const doomed = collectWorktreePurgeDoomedIds(s, worktreeIdSet)
  const editorBufferKeepRequest = noticeRemovedUnsavedFiles(s, doomed.removedFileIds)
  const omitters = createWorktreePurgeOmitters(s, worktreeIdSet, doomed)
  const {
    omitByWorktree,
    omitWorkspaceLineageByWorktree,
    omitWorkspaceSessionKeyByWorktree,
    pruneRightSidebarTabByWorktree,
    omitByPaneKey
  } = omitters

  const removedActive = s.activeWorktreeId != null && worktreeIdSet.has(s.activeWorktreeId)
  const activeFileCleared = s.activeFileId != null && doomed.removedFileIds.has(s.activeFileId)

  const nextEverActivatedWorktreeIds = (() => {
    let hit = false
    for (const id of worktreeIdSet) {
      if (s.everActivatedWorktreeIds.has(id)) {
        hit = true
        break
      }
    }
    if (!hit) {
      return s.everActivatedWorktreeIds
    }
    const next = new Set(s.everActivatedWorktreeIds)
    for (const id of worktreeIdSet) {
      next.delete(id)
    }
    return next
  })()
  const tabPrefixedSleeping = {
    sleepingAgentSessionsByPaneKey: omitByPaneKey(s.sleepingAgentSessionsByPaneKey),
    agentLaunchConfigByPaneKey: omitByPaneKey(s.agentLaunchConfigByPaneKey)
  }
  // Why both: tab-prefix omission misses a sleeping record whose tab is already gone.
  const nextSleeping = {
    ...tabPrefixedSleeping,
    ...omitSleepingAgentSessionsForWorktrees(tabPrefixedSleeping, worktreeIdSet)
  }

  const patch: Partial<AppState> = {
    editorBufferKeepRequest,
    ...removeWorkspaceUnreadState(
      s,
      [...worktreeIdSet].map((id) => ({ id }))
    ),
    ...retireWorkspaceActivityStamps(
      s,
      [...worktreeIdSet].map((id) => ({ id }))
    ),
    ...removeWorktreeLayout(s, {
      worktreeIds: worktreeIdSet,
      tabIds: doomed.doomedTabIds,
      activeFileCleared
    }),
    ...buildWorktreePurgeSurfacePatch(s, omitters, nextSleeping, changedPaneKeys),
    worktreeLineageById: omitByWorktree(s.worktreeLineageById),
    workspaceLineageByChildKey: omitWorkspaceLineageByWorktree(s.workspaceLineageByChildKey),
    restoredRuntimeHostIdByWorkspaceSessionKey: omitWorkspaceSessionKeyByWorktree(
      s.restoredRuntimeHostIdByWorkspaceSessionKey
    ),
    contestedPrimaryHostBySessionKey: omitWorkspaceSessionKeyByWorktree(
      s.contestedPrimaryHostBySessionKey
    ),
    deleteStateByWorktreeId: removeDeleteStatesForWorktreeIds(
      s.deleteStateByWorktreeId,
      worktreeIdSet
    ),
    baseStatusByWorktreeId: omitByWorktree(s.baseStatusByWorktreeId),
    remoteBranchConflictByWorktreeId: omitByWorktree(s.remoteBranchConflictByWorktreeId),
    fileSearchStateByWorktree: omitByWorktree(s.fileSearchStateByWorktree),
    recentlyClosedBrowserTabsByWorktree: omitByWorktree(s.recentlyClosedBrowserTabsByWorktree),
    pendingReconnectTabByWorktree: omitByWorktree(s.pendingReconnectTabByWorktree),
    rightSidebarTabByWorktree: pruneRightSidebarTabByWorktree(),
    rightSidebarExplorerViewByWorktree: omitByWorktree(s.rightSidebarExplorerViewByWorktree ?? {}),
    gitStatusByWorktree: omitByWorktree(s.gitStatusByWorktree),
    remoteStatusesByWorktree: omitByWorktree(s.remoteStatusesByWorktree),
    gitStatusHeadByWorktree: omitByWorktree(s.gitStatusHeadByWorktree),
    gitRebaseIndexObservationByWorktree: omitByWorktree(
      s.gitRebaseIndexObservationByWorktree ?? {}
    ),
    gitOperationRunIdentityByWorktree: omitByWorktree(s.gitOperationRunIdentityByWorktree ?? {}),
    gitBranchLineTotalByWorktree: omitByWorktree(s.gitBranchLineTotalByWorktree),
    gitIgnoredPathsByWorktree: omitByWorktree(s.gitIgnoredPathsByWorktree),
    gitConflictOperationByWorktree: omitByWorktree(s.gitConflictOperationByWorktree),
    trackedConflictPathsByWorktree: omitByWorktree(s.trackedConflictPathsByWorktree),
    gitBranchChangesByWorktree: omitByWorktree(s.gitBranchChangesByWorktree),
    gitBranchCompareSummaryByWorktree: omitByWorktree(s.gitBranchCompareSummaryByWorktree),
    gitBranchCompareRequestKeyByWorktree: omitByWorktree(s.gitBranchCompareRequestKeyByWorktree),
    gitBranchCompareRequestStatusHeadByWorktree: omitByWorktree(
      s.gitBranchCompareRequestStatusHeadByWorktree
    ),
    gitStatusHugeByWorktree: omitByWorktree(s.gitStatusHugeByWorktree),
    gitStatusReadErrorByWorktree: omitByWorktree(s.gitStatusReadErrorByWorktree),
    explorerDisplayRootByWorktree: omitByWorktree(s.explorerDisplayRootByWorktree),
    showDotfilesByWorktree: omitByWorktree(s.showDotfilesByWorktree),
    gitGraphFiltersByWorktree: omitByWorktree(s.gitGraphFiltersByWorktree ?? {}),
    notificationsMutedByWorktree: omitByWorktree(s.notificationsMutedByWorktree),
    expandedDirs: omitByWorktree(s.expandedDirs),
    recentlyClosedEditorTabsByWorktree: omitByWorktree(s.recentlyClosedEditorTabsByWorktree),
    recentlyClosedTerminalTabsByWorktree: omitByWorktree(s.recentlyClosedTerminalTabsByWorktree),
    recentlyClosedTabKindsByWorktree: omitByWorktree(s.recentlyClosedTabKindsByWorktree),
    everActivatedWorktreeIds: nextEverActivatedWorktreeIds,
    lastVisitedAtByWorktreeId: removeWorktreeVisitEntriesForTargets(
      s.lastVisitedAtByWorktreeId,
      normalizedTargets
    ),
    defaultTerminalTabsAppliedByWorktreeId: omitByWorktree(
      s.defaultTerminalTabsAppliedByWorktreeId
    ),
    activeWorktreeId: removedActive ? null : s.activeWorktreeId,
    activeWorkspaceExecutionHostId: removedActive ? null : s.activeWorkspaceExecutionHostId,
    activeWorkspaceKey: (() => {
      if (s.activeWorkspaceKey && worktreeIdSet.has(s.activeWorkspaceKey)) {
        return null
      }
      const activeScope = s.activeWorkspaceKey ? parseWorkspaceKey(s.activeWorkspaceKey) : null
      return activeScope?.type === 'worktree' && worktreeIdSet.has(activeScope.worktreeId)
        ? null
        : s.activeWorkspaceKey
    })()
  }
  releasePurgedChatSendEchoes(s.unifiedTabsByWorktree, patch.unifiedTabsByWorktree, worktreeIdSet)
  return patch
}

/** A removed host's stamps: a copy whose id survives on another host skips the full purge, and dropped folders have none. */
export function retireRemovedHostStamps(
  s: AppState,
  removedTargets: readonly WorktreePurgeTarget[],
  survivingFolders: readonly FolderWorkspace[]
): Partial<AppState> {
  return {
    ...retireWorkspaceActivityStamps(
      s,
      removedTargets.filter((target) => target.hostId)
    ),
    ...retireDroppedFolderStamps(s, selectFolderWorkspaces(s), survivingFolders)
  }
}
