import { withoutTextsOfRemovedWorkspaces } from '@/lib/workspace/persistence/stranded-editor-drafts'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { forgetCombinedDiffViewsForWorktrees } from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { forgetDisplayedPanesForWorktrees } from '@/lib/workspace/activity/worktree-card-slot-pane-index'
import { forgetDiffCommentFailureOwners } from '../../diff-comments/diff-comment-failure-owners'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { removeDeleteStatesForWorktreeIds } from './worktree-delete-state'
import { removeWorktreeVisitEntries } from '@/lib/workspace/activation/worktree-visit-recency'
import { forgetAmbiguousOwnerWarnings } from '@/lib/workspace/ownership/ambiguous-owner-warning'
import { omitRecordKeys } from './record-key-omission'
import { removeWorkspaceUnreadState } from '../../workspace-attention/workspace-unread-removal'
import { retireWorkspaceActivityStamps } from '../session/workspace-activity-stamps'
import { removeWorktreeLayout } from '../../tabs/worktree-layout-lifecycle'
import { omitSleepingAgentSessionsForWorktrees } from './sleeping-agent-session-omission'
import {
  noticeRemovedUnsavedFiles,
  type ConfirmedUnsavedDiscards
} from './removed-workspace-unsaved-files'
import { dropKeptLateEdits } from '../../editor/buffers/editor-buffer-kept'
import type { WorktreeKeyedField } from './per-worktree-state-maps'
import type { AppState, AppStoreSet } from '../../../types'

/** Clears worktree-owned renderer state after successful removal so a reused identity cannot inherit stale preferences. */
export function applyRemoveWorktreeSuccessState(
  set: AppStoreSet,
  worktreeId: string,
  tabIds: Set<string>,
  executionHostId?: ExecutionHostId,
  confirmedDiscards?: ConfirmedUnsavedDiscards
): void {
  // Clear module caches outside store state; reused IDs must re-arm ambiguity warnings.
  forgetAmbiguousOwnerWarnings([worktreeId])
  forgetCombinedDiffViewsForWorktrees([worktreeId])
  forgetDisplayedPanesForWorktrees([{ id: worktreeId }])
  forgetDiffCommentFailureOwners([worktreeId])
  set((s) => {
    const worktreeIds = [worktreeId]
    const omitByWorktree = <T>(m: Record<string, T> | undefined) => omitRecordKeys(m, worktreeIds)
    const omitByTabId = <T>(m: Record<string, T> | undefined) => omitRecordKeys(m, tabIds)
    const currentWorktreesByRepo = selectWorktreesByRepo(s)
    let nextWorktreesByRepo = currentWorktreesByRepo
    for (const [repoId, list] of Object.entries(currentWorktreesByRepo)) {
      if (list.some((w) => w.id === worktreeId)) {
        if (nextWorktreesByRepo === currentWorktreesByRepo) {
          nextWorktreesByRepo = { ...currentWorktreesByRepo }
        }
        nextWorktreesByRepo[repoId] = list.filter((w) => w.id !== worktreeId)
      }
    }
    // Closed threads also resolve their workspace through the detected rows.
    const detectedByRepo = selectDetectedWorktreesByRepo(s)
    let nextDetectedByRepo = detectedByRepo
    for (const [repoId, result] of Object.entries(detectedByRepo ?? {})) {
      const worktrees = result.worktrees.filter((w) => w.id !== worktreeId)
      if (worktrees.length !== result.worktrees.length) {
        nextDetectedByRepo = { ...nextDetectedByRepo, [repoId]: { ...result, worktrees } }
      }
    }
    // Why: clean up per-file editor state for the removed worktree so stale drafts/view modes don't accumulate.
    const removedFileIds = new Set<string>()
    for (const file of s.openFiles) {
      if (file.worktreeId !== worktreeId) {
        continue
      }
      removedFileIds.add(file.id)
      if (file.markdownPreviewSourceFileId) {
        removedFileIds.add(file.markdownPreviewSourceFileId)
      }
    }
    const editorBufferKeepRequest = noticeRemovedUnsavedFiles(s, removedFileIds, confirmedDiscards)
    const omitByFileId = <T>(m: Record<string, T> | undefined) => omitRecordKeys(m, removedFileIds)
    const activeFileCleared = s.activeFileId
      ? s.openFiles.some((f) => f.id === s.activeFileId && f.worktreeId === worktreeId)
      : false
    const removedActiveWorktree = s.activeWorktreeId === worktreeId
    return {
      editorBufferKeepRequest,
      editorBufferKept: dropKeptLateEdits(
        s.editorBufferKept,
        (kept) => kept.worktreeId === worktreeId
      ),
      ...removeWorkspaceUnreadState(s, [{ id: worktreeId }]),
      ...retireWorkspaceActivityStamps(s, [{ id: worktreeId }]),
      ...removeWorktreeLayout(s, {
        worktreeIds: new Set(worktreeIds),
        tabIds,
        activeFileCleared
      }),
      worktreesByRepo: nextWorktreesByRepo,
      detectedWorktreesByRepo: nextDetectedByRepo,
      worktreeLineageById: omitByWorktree(s.worktreeLineageById),
      workspaceLineageByChildKey: omitRecordKeys(s.workspaceLineageByChildKey, [
        worktreeWorkspaceKey(worktreeId)
      ]),
      contestedPrimaryHostBySessionKey: omitRecordKeys(s.contestedPrimaryHostBySessionKey, [
        worktreeId,
        worktreeWorkspaceKey(worktreeId)
      ]),
      restoredRuntimeHostIdByWorkspaceSessionKey: omitRecordKeys(
        s.restoredRuntimeHostIdByWorkspaceSessionKey,
        [worktreeId, worktreeWorkspaceKey(worktreeId)]
      ),
      runtimePaneTitlesByTabId: omitByTabId(s.runtimePaneTitlesByTabId),
      runtimePaneTitleAuthoritativeRevisionByTabId: omitByTabId(
        s.runtimePaneTitleAuthoritativeRevisionByTabId
      ),
      automaticAgentResumeClaimsByTabId: omitByTabId(s.automaticAgentResumeClaimsByTabId),
      nativeChatLaunchPromptByTabId: omitByTabId(s.nativeChatLaunchPromptByTabId),
      nativeChatLaunchDraftByTabId: omitByTabId(s.nativeChatLaunchDraftByTabId),
      unverifiedPtyLossTabIds: omitByTabId(s.unverifiedPtyLossTabIds),
      localOnlyScrollbackByTabId: omitByTabId(s.localOnlyScrollbackByTabId),
      // Why: closeTab deletes these per-tab maps but removeWorktree missed them, leaking a split pane's expand flags.
      expandedPaneByTabId: omitByTabId(s.expandedPaneByTabId),
      canExpandPaneByTabId: omitByTabId(s.canExpandPaneByTabId),
      deleteStateByWorktreeId: removeDeleteStatesForWorktreeIds(
        s.deleteStateByWorktreeId,
        new Set(worktreeIds)
      ),
      baseStatusByWorktreeId: omitByWorktree(s.baseStatusByWorktreeId),
      remoteBranchConflictByWorktreeId: omitByWorktree(s.remoteBranchConflictByWorktreeId),
      fileSearchStateByWorktree: omitByWorktree(s.fileSearchStateByWorktree),
      remoteStatusesByWorktree: omitByWorktree(s.remoteStatusesByWorktree),
      recentlyClosedTerminalTabsByWorktree: omitByWorktree(s.recentlyClosedTerminalTabsByWorktree),
      // Why: a deleted worktree's tabs can never be reopened; purge the kind list with the snapshot stacks above.
      defaultTerminalTabsAppliedByWorktreeId: omitByWorktree(
        s.defaultTerminalTabsAppliedByWorktreeId
      ),
      activeWorktreeId: removedActiveWorktree ? null : s.activeWorktreeId,
      activeWorkspaceExecutionHostId: removedActiveWorktree
        ? null
        : s.activeWorkspaceExecutionHostId,
      // Why: closeBrowserTab records a Cmd+Shift+T undo snapshot, but a deleted worktree's tabs can't be restored; purge it.
      recentlyClosedBrowserTabsByWorktree: omitByWorktree(s.recentlyClosedBrowserTabsByWorktree),
      rightSidebarTabByWorktree: omitByWorktree(s.rightSidebarTabByWorktree),
      recentlyClosedChatTabsByWorktree: omitByWorktree(s.recentlyClosedChatTabsByWorktree),
      rightSidebarExplorerViewByWorktree: omitByWorktree(s.rightSidebarExplorerViewByWorktree),
      pendingReconnectTabByWorktree: omitByWorktree(s.pendingReconnectTabByWorktree),
      editorDrafts: omitByFileId(s.editorDrafts),
      strandedEditorDrafts: withoutTextsOfRemovedWorkspaces(
        s.strandedEditorDrafts,
        (key) => key === worktreeId
      ),
      markdownViewMode: omitByFileId(s.markdownViewMode),
      markdownRichModeSizeOverride: omitByFileId(s.markdownRichModeSizeOverride),
      editorViewMode: omitByFileId(s.editorViewMode),
      markdownFrontmatterVisible: omitByFileId(s.markdownFrontmatterVisible),
      editorCursorLine: omitByFileId(s.editorCursorLine),
      explorerDisplayRootByWorktree: omitByWorktree(s.explorerDisplayRootByWorktree),
      showDotfilesByWorktree: omitByWorktree(s.showDotfilesByWorktree),
      gitGraphFiltersByWorktree: omitByWorktree(s.gitGraphFiltersByWorktree ?? {}),
      notificationsMutedByWorktree: omitByWorktree(s.notificationsMutedByWorktree),
      expandedDirs: omitByWorktree(s.expandedDirs),
      gitStatusHugeByWorktree: omitByWorktree(s.gitStatusHugeByWorktree),
      gitStatusReadErrorByWorktree: omitByWorktree(s.gitStatusReadErrorByWorktree),
      // Why: git status/compare caches stop refreshing once the worktree is deleted; remove them so no stale badges/diffs linger.
      gitStatusByWorktree: omitByWorktree(s.gitStatusByWorktree),
      gitStatusHostByWorktree: omitByWorktree(s.gitStatusHostByWorktree),
      gitStatusHeadByWorktree: omitByWorktree(s.gitStatusHeadByWorktree),
      gitStatusIgnoreCaseByWorktree: omitByWorktree(s.gitStatusIgnoreCaseByWorktree),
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
      sourceControlVisibleRowsByWorktree: omitByWorktree(s.sourceControlVisibleRowsByWorktree),
      everActivatedWorktreeIds: s.everActivatedWorktreeIds.has(worktreeId)
        ? new Set([...s.everActivatedWorktreeIds].filter((id) => id !== worktreeId))
        : s.everActivatedWorktreeIds,
      lastVisitedAtByWorktreeId: removeWorktreeVisitEntries(
        s.lastVisitedAtByWorktreeId,
        new Set(worktreeIds),
        executionHostId
      ),
      // Provider-session events can reinsert worktree-scoped sleep records after terminal shutdown while teardown awaits (#24784).
      ...omitSleepingAgentSessionsForWorktrees(s, new Set(worktreeIds)),
      sortEpoch: s.sortEpoch + 1
    } satisfies Partial<AppState> & Record<WorktreeKeyedField, unknown>
  })
}
