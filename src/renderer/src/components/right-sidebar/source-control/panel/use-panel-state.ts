import { useSourceControlDiffCommentNotes } from '../notes/use-diff-comment-notes'
import { useSourceControlStoreActions } from '../listing/use-store-actions'
import { useSourceControlWorktreeContext } from '../listing/use-worktree-context'
import { useSourceControlBranchLineTotalGate } from '../sync/use-branch-line-total-gate'
import { requestBranchLineTotalStatus } from '../sync/branch-line-total-request-gate'
import { useSourceControlStatusRefresh } from '../sync/use-status-refresh'
import { useSourceControlPanelViewState } from './use-panel-view-state'
import { useSourceControlWorktreeOperationState } from './use-worktree-operation-state'

export function useSourceControlPanelState() {
  const context = useSourceControlWorktreeContext()
  const storeActions = useSourceControlStoreActions(context.activeRepo, context.activeWorktree)
  const {
    activeConnectionId,
    activeRepoTarget,
    activeWorktree,
    activeWorktreeId,
    activeWorktreeInstanceId,
    branchSummary,
    conflictOperation,
    isBranchVisible,
    isFolder,
    repositoryHuge,
    settings,
    worktreePath
  } = context

  const notes = useSourceControlDiffCommentNotes({
    activeWorktreeId,
    deleteDiffCommentsByIds: storeActions.deleteDiffCommentsByIds
  })
  const viewState = useSourceControlPanelViewState({
    activeWorktreeId,
    settings,
    owner: JSON.stringify([activeRepoTarget, activeConnectionId, activeWorktreeInstanceId]),
    updateSettings: storeActions.updateSettings
  })
  const operationState = useSourceControlWorktreeOperationState({
    activeWorktreeId,
    activeWorktreeInstanceId,
    conflictOperation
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
  useSourceControlBranchLineTotalGate({
    activeWorktreeId,
    branchSummary,
    isBranchVisible,
    isFolder,
    onMergeBaseReady: () => {
      if (activeWorktreeId) {
        requestBranchLineTotalStatus(activeWorktreeId)
      }
    }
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
