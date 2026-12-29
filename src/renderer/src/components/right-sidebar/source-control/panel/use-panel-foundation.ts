import { useCallback, useEffect } from 'react'
import { useAppStore } from '@/store'
import { useSourceControlAi } from '../ai/use-ai'
import { useSourceControlFileListing } from '../listing/use-file-listing'
import { useSourceControlReviewContext } from '../review/use-review-context'
import { changeScopeKey } from './change-scope'
import { useFileListScrollMemory } from './use-file-list-scroll-memory'
import { useSourceControlPanelState } from './use-panel-state'
import { isEmbeddedSourceControlCard } from './worktree-scope'

/** Keep data foundation separate from action hooks so flows cannot become dependencies of the state they mutate. */
export function useSourceControlPanelFoundation() {
  const panelState = useSourceControlPanelState()
  const updateSettingsOrThrow = useCallback(
    (...args: Parameters<ReturnType<typeof useAppStore.getState>['updateSettingsOrThrow']>) =>
      useAppStore.getState().updateSettingsOrThrow(...args),
    []
  )
  const reviewContext = useSourceControlReviewContext(panelState)
  const {
    activeConnectionId,
    activeGroupId,
    activeRemoteActionSequence,
    activeRepo,
    activeRepoTarget,
    activeSourceControlLaunchPlatform,
    activeWorktreeId,
    activeWorktreeInstanceId,
    activeGitStatusHead,
    branchEntries,
    branchName,
    branchSummary,
    changeScope,
    changeScopeMenuOpen,
    collapsedSections,
    commitScopeFiles,
    collapsedTreeDirs,
    commitError,
    commitErrorDraft,
    conflictOperation,
    entries,
    fileListScrollElement,
    filterQuery,
    gitStatusLoaded,
    isBranchVisible,
    isFolder,
    isMac,
    openSettingsPage,
    openSettingsTarget,
    refreshActiveGitStatusAfterMutation,
    remoteActionError,
    repositoryHuge,
    rightSidebarTab,
    scope,
    sourceControlGroupOrder,
    sourceControlRef,
    sourceControlViewMode,
    statusReadError,
    updateRepo,
    worktreeMap,
    worktreePath
  } = panelState

  const committedRowsPending =
    changeScope.kind === 'all' &&
    (branchSummary
      ? branchSummary.status === 'loading'
      : !isFolder &&
        isBranchVisible &&
        (reviewContext.compareBaseRef !== null || reviewContext.defaultBaseRef === undefined))
  useFileListScrollMemory({
    scroller: isEmbeddedSourceControlCard(scope) ? null : fileListScrollElement,
    listKey: JSON.stringify([
      activeRepoTarget,
      activeConnectionId,
      activeWorktreeInstanceId,
      activeWorktreeId,
      changeScopeKey(changeScope)
    ]),
    filtering: filterQuery.trim() !== '',
    settled:
      changeScope.kind === 'commit'
        ? commitScopeFiles?.commitId === changeScope.commit.id &&
          (commitScopeFiles.status === 'ready' || commitScopeFiles.status === 'error')
        : (gitStatusLoaded || statusReadError !== undefined) && !committedRowsPending
  })

  const listing = useSourceControlFileListing({
    activeRemoteActionSequence,
    activeRepoTarget,
    activeWorktreeId,
    branchEntries,
    branchName,
    branchSummary,
    changeScope,
    collapsedSections,
    collapsedTreeDirs,
    commitScopeFiles,
    compareBaseRef: reviewContext.compareBaseRef,
    entries,
    filterQuery,
    headOid: gitStatusLoaded ? (activeGitStatusHead ?? null) : undefined,
    isBranchVisible,
    isFolder,
    // History feeds the scope menu, a picked commit's existence check, and the bottom Commits panel.
    isGitHistoryNeeded:
      changeScopeMenuOpen || changeScope.kind === 'commit' || !collapsedSections.has('history'),
    isMac,
    refreshActiveGitStatusAfterMutation,
    remoteActionError,
    repositoryHuge,
    rightSidebarTab,
    sourceControlGroupOrder,
    sourceControlRef,
    sourceControlViewMode,
    worktreeMap,
    worktreePath
  })
  const ai = useSourceControlAi({
    settings: panelState.settings,
    target: activeRepoTarget,
    activeRepo: activeRepo ?? null,
    activeWorktreeId,
    activeConnectionId,
    activeGroupId,
    activeSourceControlLaunchPlatform,
    conflictOperation,
    unresolvedConflicts: listing.unresolvedConflicts,
    stagedEntries: listing.grouped.staged,
    worktreePath,
    commitMessage: commitErrorDraft,
    commitError,
    pushRecoveryPrompt: listing.pushRecovery?.prompt ?? null,
    updateSettingsOrThrow,
    updateRepo,
    openSettingsTarget,
    openSettingsPage
  })
  const {
    setCommitGenerationDialogOpen,
    setPullRequestGenerationDialogOpen,
    setResolveConflictsComposerOpen,
    sourceControlAiActionsVisible
  } = ai

  useEffect(() => {
    if (sourceControlAiActionsVisible) {
      return
    }
    setResolveConflictsComposerOpen(false)
    setCommitGenerationDialogOpen(false)
    setPullRequestGenerationDialogOpen(false)
  }, [
    setCommitGenerationDialogOpen,
    setPullRequestGenerationDialogOpen,
    setResolveConflictsComposerOpen,
    sourceControlAiActionsVisible
  ])

  return { ...panelState, ...reviewContext, ...listing, ...ai }
}

export type SourceControlPanelFoundation = ReturnType<typeof useSourceControlPanelFoundation>
