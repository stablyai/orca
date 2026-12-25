import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { shouldForcePushWithLeaseForUpstream } from '../../../../../../shared/git/remotes/git-upstream-status'
import { useCallback, useEffect, useRef } from 'react'
import { useTaskFolderMemberReview } from '../panel/task-folder-member-review'
import type { SourceControlPanelFoundation } from '../panel/use-panel-foundation'
import { useSourceControlCreatePrIntentCommitMessage } from '../review/use-create-pr-intent-commit-message'
import { useSourceControlConflictAbort } from '../sync/use-conflict-abort'
import { useSourceControlRemoteActionRunner } from '../sync/use-remote-action-runner'
import { useSourceControlRebaseContinue } from '../sync/use-rebase-continue'
import { resolveRebaseContinueState } from '../panel/base-rebase-state'
import { useSourceControlCommitAction } from './use-commit-action'
import { useSourceControlCommitMessageGeneration } from './use-commit-message-generation'

export function useSourceControlCommitFlows(foundation: SourceControlPanelFoundation) {
  const {
    activeRepo,
    activeRepoTarget,
    activeWorktree,
    activeWorktreeId,
    allocateCommitMessageGenerationRequestId,
    beginGitBranchCompareRequest,
    branchName,
    compareBaseRef,
    conflictOperation,
    effectiveBaseRef,
    fastForwardBranch,
    fetchBranch,
    getCreatePrIntentOperationTarget,
    grouped,
    openCommitGenerationDialog,
    operationStore,
    pullBranch,
    pushBranch,
    rebaseFromBase,
    refreshActiveGitStatusAfterMutation,
    refreshBranchCompareRef,
    refreshGitHistoryRef,
    remoteStatus,
    remoteStatusForActions,
    setCommitMessageGenerationRecord,
    syncBranch,
    unresolvedConflicts,
    updateCommitDraft,
    updateCommitMessageGenerationRecord,
    worktreePath
  } = foundation

  const review = useTaskFolderMemberReview()
  const notify = review?.memberRootPath === worktreePath ? review.onStatusChange : undefined
  useEffect(() => {
    notify?.()
  }, [
    notify,
    foundation.entries,
    foundation.activeGitStatusHead,
    branchName,
    remoteStatus?.hasUpstream,
    remoteStatus?.upstreamName,
    remoteStatus?.ahead,
    remoteStatus?.behind
  ])
  const { activeGitStatusHead: head, gitStatusLoaded } = foundation
  const { staged } = grouped
  const previous = useRef<{
    head: typeof head
    branchName: string
    staged: typeof staged
    remoteStatus: typeof remoteStatus
  } | null>(null)
  useEffect(() => {
    if (!gitStatusLoaded || !review || review.memberRootPath !== worktreePath) {
      previous.current = null
      return
    }
    const last = previous.current
    previous.current = { head, branchName, staged, remoteStatus }
    if (!last || operationStore.getState().isCommitting) {
      return
    }
    const indexChanged =
      last.staged !== staged &&
      (last.staged.length !== staged.length ||
        staged.some((entry, index) => {
          const old = last.staged[index]
          return (
            entry.path !== old.path ||
            entry.oldPath !== old.oldPath ||
            entry.indexOid !== old.indexOid ||
            entry.indexMode !== old.indexMode ||
            entry.status !== old.status
          )
        }))
    const upstreamChanged =
      last.remoteStatus?.hasUpstream !== remoteStatus?.hasUpstream ||
      last.remoteStatus?.upstreamOid !== remoteStatus?.upstreamOid ||
      last.remoteStatus?.upstreamName !== remoteStatus?.upstreamName ||
      last.remoteStatus?.ahead !== remoteStatus?.ahead ||
      last.remoteStatus?.behind !== remoteStatus?.behind
    if (last.head !== head || last.branchName !== branchName || indexChanged || upstreamChanged) {
      review.scheduleStatus?.(last.branchName === branchName && staged.length === 0 ? head : null)
    }
  }, [
    gitStatusLoaded,
    head,
    branchName,
    staged,
    remoteStatus,
    review,
    worktreePath,
    operationStore
  ])

  const commitAction = useSourceControlCommitAction({
    activeRepoTarget,
    activeWorktree,
    activeWorktreeId,
    beginGitBranchCompareRequest,
    compareBaseRef,
    operationStore,
    refreshActiveGitStatusAfterMutation,
    refreshBranchCompareRef,
    refreshGitHistoryRef,
    head,
    branchName,
    entries: foundation.entries,
    displayedUpstream: remoteStatusForActions ?? remoteStatus,
    unresolvedConflictCount: unresolvedConflicts.length,
    updateCommitDraft,
    worktreePath
  })
  const commitMessageGeneration = useSourceControlCommitMessageGeneration({
    activeRepo,
    activeRepoTarget,
    activeWorktreeId,
    allocateCommitMessageGenerationRequestId,
    openCommitGenerationDialog,
    operationStore,
    setCommitMessageGenerationRecord,
    updateCommitDraft,
    updateCommitMessageGenerationRecord,
    worktreePath
  })
  const { handleCommit: commitStagedChanges, handleCompleteMerge } = commitAction
  const { handleCancelGenerate } = commitMessageGeneration
  // Cancel box generation when committing its draft so a late reply cannot refill it; Create PR has its own target.
  const handleCommit = useCallback<typeof commitStagedChanges>(
    (messageOverride, options) => {
      if (!options?.target) {
        handleCancelGenerate()
      }
      return commitStagedChanges(messageOverride, options)
    },
    [commitStagedChanges, handleCancelGenerate]
  )
  const createPrIntentCommitMessage = useSourceControlCreatePrIntentCommitMessage({
    activeRepo,
    getCreatePrIntentOperationTarget,
    operationStore
  })
  const { runRemoteAction } = useSourceControlRemoteActionRunner({
    displayedUpstream: remoteStatusForActions ?? remoteStatus,
    head,
    activeRepoTarget,
    activeWorktree,
    activeWorktreeId,
    branchName,
    effectiveBaseRef,
    fastForwardBranch,
    fetchBranch,
    grouped,
    operationStore,
    pullBranch,
    pushBranch,
    rebaseFromBase,
    refreshActiveGitStatusAfterMutation,
    refreshBranchCompareRef,
    refreshGitHistoryRef,
    syncBranch,
    worktreePath
  })
  // Run remote follow-ups only after commit succeeds.
  const runCompoundCommitAction = useCallback(
    async (remoteKind: 'push' | 'sync'): Promise<void> => {
      const memberProof =
        review && review.memberRootPath === worktreePath ? review.capture?.() : undefined
      const ok = await handleCommit(undefined, { memberProof })
      if (!ok) {
        return
      }
      const force =
        remoteKind === 'push' &&
        shouldForcePushWithLeaseForUpstream(remoteStatusForActions ?? remoteStatus)
      const result = await runRemoteAction(force ? 'force_push' : remoteKind, { memberProof })
      if (memberProof && result.status === 'skipped') {
        toast.info(
          translate(
            'auto.components.right.sidebar.SourceControl.memberPushSkipped',
            'Committed locally. Another operation is running. Push when it finishes.'
          )
        )
      }
    },
    [handleCommit, remoteStatus, remoteStatusForActions, runRemoteAction, review, worktreePath]
  )

  const conflictAbort = useSourceControlConflictAbort({
    activeRepoTarget,
    activeWorktreeId,
    conflictOperation,
    operationStore,
    refreshActiveGitStatusAfterMutation,
    refreshBranchCompareRef,
    refreshGitHistoryRef,
    worktreePath
  })
  const rebaseContinue = useSourceControlRebaseContinue({
    activeRepoTarget,
    activeWorktreeId,
    conflictOperation,
    operationStore,
    rebaseStopUnread:
      resolveRebaseContinueState(
        foundation.rebaseStop,
        foundation.activeGitStatusHead,
        foundation.rebaseStopInspectFailure
      ) === 'unknown',
    refreshActiveGitStatusAfterMutation,
    refreshBranchCompareRef,
    refreshGitHistoryRef,
    statusHead: foundation.activeGitStatusHead,
    rebaseStop: foundation.rebaseStop,
    inspectFailure: foundation.rebaseStopInspectFailure,
    indexObservation: foundation.rebaseIndexObservation,
    inspectionWorkspaceKey: foundation.inspectionWorkspaceKey,
    worktreePath
  })

  return {
    handleCommit,
    handleCompleteMerge,
    ...commitMessageGeneration,
    ...createPrIntentCommitMessage,
    runRemoteAction,
    runCompoundCommitAction,
    ...conflictAbort,
    ...rebaseContinue
  }
}

export type SourceControlCommitFlows = ReturnType<typeof useSourceControlCommitFlows>
