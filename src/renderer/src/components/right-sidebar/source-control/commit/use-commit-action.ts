import { BACKEND_OUTCOME_UNKNOWN_CODE } from '#shared/backend/backend-document-ipc'
import { verifyMemberProof } from '../panel/verify-member-proof'
import { useTaskFolderMemberReview, type MemberProof } from '../panel/task-folder-member-review'
import { GIT_GRAPH_REFRESH_EVENT } from '@/lib/source-control/graph/git-graph-refresh-event'
import { hostCopyCodedText } from '@/lib/host-copy/host-copy-text'
import type { GitCommitOutcome } from '#shared/host-copy/host-copy'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { requireGitOwnerTarget } from '../sync/worktree-git-owner-target'
import { translate } from '@/i18n/i18n'
import { sourceControlConnectionId, useSourceControlScope } from '../panel/worktree-scope'
import {
  failureToastText,
  outcomeUnknownText,
  readIpcErrorDetail
} from '@/runtime/errors/ipc-error'
import {
  commitRuntimeGit,
  completeRuntimeGitMerge
} from '@/runtime/source-control/git/runtime-git-sync-client'
import type { SourceControlOperationTarget } from '../listing/operation-target'
import type { SourceControlStoreActions } from '../listing/use-store-actions'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'
import type { SourceControlWorktreeOperationState } from '../panel/use-worktree-operation-state'
import type { SourceControlStatusRefresh } from '../sync/use-status-refresh'
import { runWithFinally } from '@/lib/run-with-finally'
import { recordSentCommit } from './sent-commit'
import { writeSentCommit } from '../panel/worktree-operation-store'

/** Explicit targets keep Create PR commits on their starting worktree after navigation. */
export function useSourceControlCommitAction({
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
  entries,
  displayedUpstream,
  unresolvedConflictCount,
  updateCommitDraft,
  worktreePath
}: {
  activeRepoTarget: SourceControlWorktreeContext['activeRepoTarget']
  activeWorktree: SourceControlWorktreeContext['activeWorktree']
  activeWorktreeId: string | null
  beginGitBranchCompareRequest: SourceControlStoreActions['beginGitBranchCompareRequest']
  compareBaseRef: string | null
  operationStore: SourceControlWorktreeOperationState['operationStore']
  refreshActiveGitStatusAfterMutation: SourceControlStatusRefresh['refreshActiveGitStatusAfterMutation']
  refreshBranchCompareRef: React.RefObject<() => Promise<void>>
  refreshGitHistoryRef: React.RefObject<() => Promise<void>>
  head: string | null
  branchName: string
  entries: SourceControlWorktreeContext['entries']
  displayedUpstream: SourceControlWorktreeContext['remoteStatus']
  unresolvedConflictCount: number
  updateCommitDraft: SourceControlWorktreeOperationState['updateCommitDraft']
  worktreePath: string | null
}) {
  const scope = useSourceControlScope()
  const memberReview = useTaskFolderMemberReview()
  const handleCommit = useCallback(
    async (
      messageOverride?: string,
      options?: {
        skipStagedSnapshotCheck?: boolean
        memberProof?: MemberProof
        skipActiveConflictCheck?: boolean
        target?: SourceControlOperationTarget
      }
    ): Promise<boolean> => {
      const target =
        options?.target ??
        (activeWorktreeId && worktreePath
          ? {
              target: activeRepoTarget,
              worktreeId: activeWorktreeId,
              worktreePath,
              connectionId: sourceControlConnectionId(scope, activeWorktreeId),
              pushTarget: activeWorktree?.pushTarget
            }
          : null)
      if (!target) {
        return false
      }
      const message = (messageOverride ?? operationStore.getState().draft).trim()
      if (
        !message ||
        (!options?.skipStagedSnapshotCheck && !entries.some((entry) => entry.area === 'staged')) ||
        (!options?.skipActiveConflictCheck && unresolvedConflictCount > 0)
      ) {
        return false
      }

      // Admission reads the owner record synchronously so a double-click or remount cannot resubmit.
      if (operationStore.getState().isCommitting) {
        return false
      }
      // Create PR stages and refreshes after this render, so read the status it ended with.
      const { observedStatus } = operationStore.getState()
      operationStore.setState({ isCommitting: true, commitError: null })
      writeSentCommit(operationStore, observedStatus && recordSentCommit(message, observedStatus))
      return runWithFinally(
        async () => {
          try {
            const member =
              memberReview?.memberRootPath === target.worktreePath ? memberReview : null
            const proof = options?.memberProof ?? member?.capture?.()
            if (member && proof && !options?.target) {
              await verifyMemberProof(
                proof,
                target,
                head,
                branchName,
                entries,
                options?.memberProof
                  ? { kind: 'commit_push', upstream: displayedUpstream }
                  : { kind: 'commit' }
              )
            }
            const commitResult = member
              ? await member.commit(message, proof)
              : await commitRuntimeGit(
                  {
                    // Route commits through workspace ownership rather than focused runtime.
                    target: requireGitOwnerTarget(target.target),
                    worktreeId: target.worktreeId,
                    worktreePath: target.worktreePath,
                    connectionId: target.connectionId
                  },
                  message
                )
            if (!commitResult.success) {
              const commitMayBeDone = commitResult.errorCode === BACKEND_OUTCOME_UNKNOWN_CODE
              operationStore.setState({
                commitError: commitMayBeDone
                  ? outcomeUnknownText()
                  : hostCopyCodedText(
                      commitResult.errorCode,
                      commitResult.error ?? 'Commit failed'
                    ),
                commitMayBeDone
              })
              return false
            }

            // Clear only an unchanged submitted draft so typing during commit cannot lose new edits.
            updateCommitDraft((current) => (current.trim() !== message ? current : ''))
            operationStore.setState({ commitError: null })
            writeSentCommit(operationStore, null)
            if (!options?.target) {
              void refreshActiveGitStatusAfterMutation()
            }
            // Set compare loading immediately so No changes cannot flash before the post-commit comparison arrives.
            if (!options?.target && compareBaseRef) {
              beginGitBranchCompareRequest(
                target.worktreeId,
                `${target.worktreeId}:${compareBaseRef}:${Date.now()}:post-commit`,
                compareBaseRef
              )
            }
            if (!options?.target) {
              void refreshBranchCompareRef.current()
              window.dispatchEvent(
                new CustomEvent(GIT_GRAPH_REFRESH_EVENT, { detail: target.worktreeId })
              )
              void refreshGitHistoryRef.current()
            }
            return true
          } catch (error) {
            if (memberReview && !options?.target) {
              void refreshActiveGitStatusAfterMutation()
            }
            operationStore.setState({
              commitError: readIpcErrorDetail(error) ?? 'Commit failed',
              commitMayBeDone: false
            })
            return false
          }
        },
        () => {
          operationStore.setState({ isCommitting: false })
        }
      )
    },
    [
      scope,
      memberReview,
      activeRepoTarget,
      activeWorktree?.pushTarget,
      activeWorktreeId,
      beginGitBranchCompareRequest,
      compareBaseRef,
      operationStore,
      refreshActiveGitStatusAfterMutation,
      refreshBranchCompareRef,
      refreshGitHistoryRef,
      head,
      branchName,
      entries,
      displayedUpstream,
      updateCommitDraft,
      unresolvedConflictCount,
      worktreePath
    ]
  )

  const handleCompleteMerge = useCallback(async (): Promise<void> => {
    if (!activeWorktreeId || !worktreePath || unresolvedConflictCount > 0) {
      return
    }
    if (operationStore.getState().isCommitting) {
      return
    }
    operationStore.setState({ isCommitting: true })
    const result = await runWithFinally<GitCommitOutcome>(
      async () => {
        try {
          return await completeRuntimeGitMerge({
            target: requireGitOwnerTarget(activeRepoTarget),
            worktreeId: activeWorktreeId,
            worktreePath,
            connectionId: sourceControlConnectionId(scope, activeWorktreeId)
          })
        } catch (error) {
          return { success: false, error: readIpcErrorDetail(error) }
        }
      },
      () => {
        operationStore.setState({ isCommitting: false })
      }
    )
    void refreshActiveGitStatusAfterMutation()
    if (!result.success) {
      // The commit area and its inline error stay hidden while the merge is paused.
      toast.error(
        ...failureToastText(
          result.errorCode === BACKEND_OUTCOME_UNKNOWN_CODE,
          translate(
            'auto.components.right.sidebar.source.control.commit.completeMergeFailed',
            'Complete merge failed'
          ),
          result.error && hostCopyCodedText(result.errorCode, result.error)
        )
      )
      return
    }
    if (compareBaseRef) {
      beginGitBranchCompareRequest(
        activeWorktreeId,
        `${activeWorktreeId}:${compareBaseRef}:${Date.now()}:post-commit`,
        compareBaseRef
      )
    }
    void refreshBranchCompareRef.current()
    window.dispatchEvent(new CustomEvent(GIT_GRAPH_REFRESH_EVENT, { detail: activeWorktreeId }))
    void refreshGitHistoryRef.current()
  }, [
    activeRepoTarget,
    activeWorktreeId,
    beginGitBranchCompareRequest,
    compareBaseRef,
    operationStore,
    refreshActiveGitStatusAfterMutation,
    refreshBranchCompareRef,
    refreshGitHistoryRef,
    scope,
    unresolvedConflictCount,
    worktreePath
  ])

  return { handleCommit, handleCompleteMerge }
}

export type SourceControlCommitAction = ReturnType<typeof useSourceControlCommitAction>
