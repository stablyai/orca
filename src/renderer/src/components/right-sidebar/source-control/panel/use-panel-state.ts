import { useSourceControlDiffCommentNotes } from '../notes/use-diff-comment-notes'
import { useSourceControlStoreActions } from '../listing/use-store-actions'
import { useSourceControlWorktreeContext } from '../listing/use-worktree-context'
import { useSourceControlBranchLineTotalGate } from '../sync/use-branch-line-total-gate'
import { useSourceControlStatusRefresh } from '../sync/use-status-refresh'
import { changeScopeKey } from './change-scope'
import { useFileListScrollMemory } from './use-file-list-scroll-memory'
import { useSourceControlPanelViewState } from './use-panel-view-state'
import { useSourceControlWorktreeOperationState } from './use-worktree-operation-state'
import { isEmbeddedSourceControlCard } from './worktree-scope'

export function useSourceControlPanelState() {
  const context = useSourceControlWorktreeContext()
  const storeActions = useSourceControlStoreActions()
  const {
    activeConnectionId,
    activeRepoTarget,
    activeWorktree,
    activeWorktreeId,
    activeWorktreeInstanceId,
    branchSummary,
    conflictOperation,
    gitStatusLoaded,
    isBranchVisible,
    isFolder,
    repositoryHuge,
    scope,
    settings,
    statusReadError,
    worktreePath
  } = context

  const notes = useSourceControlDiffCommentNotes({
    activeWorktreeId,
    deleteDiffCommentsByIds: storeActions.deleteDiffCommentsByIds
  })
  const owner = JSON.stringify([activeRepoTarget, activeConnectionId, activeWorktreeInstanceId])
  const viewState = useSourceControlPanelViewState({
    activeWorktreeId,
    settings,
    owner,
    updateSettings: storeActions.updateSettings
  })
  const { changeScope, commitScopeFiles } = viewState
  useFileListScrollMemory({
    scroller: isEmbeddedSourceControlCard(scope) ? null : viewState.fileListScrollElement,
    workspaceKey: JSON.stringify([owner, activeWorktreeId]),
    scopeKey: changeScopeKey(changeScope),
    filtering: viewState.filterQuery.trim() !== '',
    settled:
      changeScope.kind === 'commit'
        ? commitScopeFiles?.status === 'ready' || commitScopeFiles?.status === 'error'
        : (gitStatusLoaded || statusReadError !== undefined) && branchSummary?.status !== 'loading'
  })
  const operationState = useSourceControlWorktreeOperationState({
    activeWorktreeId,
    activeWorktreeInstanceId,
    conflictOperation
  })
  useSourceControlBranchLineTotalGate({
    activeWorktreeId,
    branchSummary,
    isBranchVisible,
    isFolder
  })
  const statusRefresh = useSourceControlStatusRefresh({
    activeRepoTarget,
    activeWorktreeId,
    worktreePath,
    activePushTarget: activeWorktree?.pushTarget,
    isFolder,
    repositoryHuge,
    activeConnectionId,
    activeWorktreeInstanceId
  })

  return {
    ...context,
    ...storeActions,
    ...notes,
    ...viewState,
    ...operationState,
    ...statusRefresh
  }
}

export type SourceControlPanelState = ReturnType<typeof useSourceControlPanelState>
