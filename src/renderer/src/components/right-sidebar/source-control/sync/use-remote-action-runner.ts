import { reviewedPushLease, verifyMemberProof } from '../panel/verify-member-proof'
import { useTaskFolderMemberReview, type MemberProof } from '../panel/task-folder-member-review'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import { useCallback } from 'react'
import { displayedPushLease } from '#shared/git/remotes/git-upstream-status'
import { sourceControlConnectionId, useSourceControlScope } from '../panel/worktree-scope'
import { isSyncPushStageError } from '@/lib/source-control/remote/source-control-remote-error'
import {
  captureSourceControlRecoveryEntrySnapshot,
  type SourceControlActionError
} from './action-error'
import type { SourceControlOperationTarget } from '../listing/operation-target'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import type { SourceControlFileListing } from '../listing/use-file-listing'
import type { SourceControlStoreActions } from '../listing/use-store-actions'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'
import type { SourceControlLinkedReviews } from '../review/use-linked-reviews'
import type { SourceControlWorktreeOperationState } from '../panel/use-worktree-operation-state'
import { refreshSourceControlAfterRemoteAction, resolveRemoteActionError } from './remote-refresh'
import { orcaRebaseMarkerFromResult } from './orca-rebase-marker'
import { recordFailedRemoteAction } from './settle-worktree-notices'
import type { SourceControlStatusRefresh } from './use-status-refresh'
import { runWithFinally } from '@/lib/run-with-finally'
import { isBackendOutcomeUnknown } from '#shared/backend/backend-document-ipc'
import { errorMessage } from '#shared/errors/error-message'
import { runGitRemoteOutcome } from '@/diagnostics/telemetry/workflow-outcomes'

type SourceControlRemoteActionKind =
  | 'push'
  | 'force_push'
  | 'pull'
  | 'fast_forward'
  | 'sync'
  | 'fetch'
  | 'publish'
  | 'rebase'

// Distinguish failures from supersession/no-ops so Create PR cannot treat supersession as destructive failure.
type RunRemoteActionResult =
  | { status: 'ok'; autostashConflict?: boolean }
  | { status: 'failed'; error: SourceControlActionError }
  | { status: 'superseded' }
  | { status: 'skipped' }

type MemberReview = NonNullable<ReturnType<typeof useTaskFolderMemberReview>>
type PushKind = Extract<SourceControlRemoteActionKind, 'publish' | 'push' | 'force_push'>

const isPushKind = (kind: SourceControlRemoteActionKind): kind is PushKind =>
  kind === 'publish' || kind === 'push' || kind === 'force_push'

/** Pushes a folder task's member checkout, which must still be what the user reviewed. */
function pushReviewedMember(
  kind: PushKind,
  memberReview: MemberReview,
  push: {
    branchName: string
    displayedUpstream: SourceControlWorktreeContext['remoteStatus']
    entries: GitStatusEntry[]
    head: string | null
    memberProof: MemberProof | undefined
    target: SourceControlOperationTarget
    targetWasGiven: boolean
  }
): Promise<void> {
  const { branchName, displayedUpstream, entries, head, memberProof, target } = push
  const end = appStoreActions.beginRemoteOperation(kind, target.worktreeId)
  return runGitRemoteOutcome(
    () => useAppStore.getState().settings?.telemetry,
    kind === 'force_push' ? 'force_push' : 'push',
    (markPush) =>
      runWithFinally(async () => {
        const proof = memberProof ?? memberReview.capture?.()
        if (proof && !push.targetWasGiven && !memberProof) {
          await verifyMemberProof(proof, target, head, branchName, entries, {
            kind: 'push',
            upstream: displayedUpstream
          })
        }
        const forceWithLease = kind === 'force_push' ? reviewedPushLease(displayedUpstream) : false
        markPush()
        const request = {
          pushTarget: target.pushTarget,
          forceWithLease,
          setUpstream: kind === 'publish'
        }
        await memberReview.push(request, proof)
      }, end)
  )
}

function describeRemoteActionError(
  kind: SourceControlRemoteActionKind,
  error: unknown,
  action: {
    branchName: string | null
    entrySnapshot: ReturnType<typeof captureSourceControlRecoveryEntrySnapshot>
    sequence: number
    worktreePath: string
  }
): SourceControlActionError {
  return {
    kind,
    message: resolveRemoteActionError(kind, error),
    rawError: errorMessage(error),
    outcomeUnknown: isBackendOutcomeUnknown(error),
    syncPushStage: kind === 'sync' ? isSyncPushStageError(error) : false,
    branchName: action.branchName,
    worktreePath: action.worktreePath,
    entriesSnapshot: action.entrySnapshot.entries,
    entriesSnapshotTotalCount: action.entrySnapshot.totalCount,
    sequence: action.sequence
  }
}

/** Store slices own failure toasts; swallow remote-action errors here. */
export function useSourceControlRemoteActionRunner({
  activeRepoTarget,
  activeWorktreeId,
  head,
  displayedUpstream,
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
  reviewPushTarget,
  syncBranch,
  worktreePath
}: {
  activeRepoTarget: SourceControlWorktreeContext['activeRepoTarget']
  activeWorktreeId: string | null
  head: string | null
  displayedUpstream: SourceControlWorktreeContext['remoteStatus']
  branchName: string
  effectiveBaseRef: string | null
  fastForwardBranch: SourceControlStoreActions['fastForwardBranch']
  fetchBranch: SourceControlStoreActions['fetchBranch']
  grouped: SourceControlFileListing['grouped']
  operationStore: SourceControlWorktreeOperationState['operationStore']
  pullBranch: SourceControlStoreActions['pullBranch']
  pushBranch: SourceControlStoreActions['pushBranch']
  rebaseFromBase: SourceControlStoreActions['rebaseFromBase']
  refreshActiveGitStatusAfterMutation: SourceControlStatusRefresh['refreshActiveGitStatusAfterMutation']
  refreshBranchCompareRef: React.RefObject<() => Promise<void>>
  refreshGitHistoryRef: React.RefObject<() => Promise<void>>
  reviewPushTarget: SourceControlLinkedReviews['reviewPushTarget']
  syncBranch: SourceControlStoreActions['syncBranch']
  worktreePath: string | null
}) {
  const scope = useSourceControlScope()
  const memberReview = useTaskFolderMemberReview()
  const runRemoteAction = useCallback(
    async (
      kind: SourceControlRemoteActionKind,
      options?: {
        target?: SourceControlOperationTarget
        memberProof?: MemberProof
        baseRef?: string | null
      }
    ): Promise<RunRemoteActionResult> => {
      const target =
        options?.target ??
        (activeWorktreeId && worktreePath
          ? {
              target: activeRepoTarget,
              worktreeId: activeWorktreeId,
              worktreePath,
              connectionId: sourceControlConnectionId(scope, activeWorktreeId),
              pushTarget: reviewPushTarget
            }
          : null)
      if (!target) {
        return { status: 'skipped' }
      }
      const memberPush = isPushKind(kind) && memberReview?.memberRootPath === target.worktreePath
      if (
        memberPush &&
        useAppStore.getState().remoteOperations.some((op) => op.worktreeId === target.worktreeId)
      ) {
        return { status: 'skipped' }
      }
      const sequence = operationStore.getState().remoteActionSequence + 1
      operationStore.setState({ remoteActionSequence: sequence, remoteActionError: null })
      const targetIsActiveWorktree = target.worktreeId === activeWorktreeId
      const entries = targetIsActiveWorktree
        ? [...grouped.staged, ...grouped.unstaged, ...grouped.untracked]
        : []
      const branch = [
        target.worktreeId,
        target.worktreePath,
        target.connectionId,
        target.pushTarget
      ] as const
      const recoveryEntrySnapshot = captureSourceControlRecoveryEntrySnapshot(entries)
      const failureBranchName = targetIsActiveWorktree ? branchName || null : null
      // A push or pull that lands reconciles with the remote, so the post-rebase Pull hiding retires.
      // A rejected one leaves the divergence the rebase made, so the marker stays.
      const retireOrcaRebaseMarker = (): void => {
        if (targetIsActiveWorktree) {
          operationStore.setState({ orcaRebase: null })
        }
      }
      return runWithFinally(
        async () => {
          try {
            if (isPushKind(kind)) {
              await (memberPush && memberReview
                ? pushReviewedMember(kind, memberReview, {
                    branchName,
                    displayedUpstream,
                    entries,
                    head,
                    memberProof: options?.memberProof,
                    targetWasGiven: Boolean(options?.target),
                    target
                  })
                : pushBranch(
                    target.worktreeId,
                    target.worktreePath,
                    kind === 'publish',
                    target.connectionId,
                    target.pushTarget,
                    {
                      // Commit & Force Push runs this callback from the render that was clicked.
                      ...(kind === 'force_push'
                        ? { forceWithLease: true, pushLease: displayedPushLease(displayedUpstream) }
                        : {}),
                      runtimeTarget: target.target
                    }
                  ))
              retireOrcaRebaseMarker()
              return { status: 'ok' }
            }
            if (kind === 'pull') {
              await pullBranch(...branch, { runtimeTarget: target.target })
              retireOrcaRebaseMarker()
              return { status: 'ok' }
            }
            if (kind === 'fast_forward') {
              const result = await fastForwardBranch(...branch, { runtimeTarget: target.target })
              retireOrcaRebaseMarker()
              return { status: 'ok', autostashConflict: result.autostashConflict === true }
            }
            if (kind === 'fetch') {
              await fetchBranch(...branch, { runtimeTarget: target.target })
              return { status: 'ok' }
            }
            if (kind === 'rebase') {
              // A new rebase replaces any earlier marker, whether or not it completes.
              retireOrcaRebaseMarker()
              const baseRef = options?.baseRef ?? effectiveBaseRef
              if (!baseRef) {
                return { status: 'skipped' }
              }
              const result = await rebaseFromBase(
                target.worktreeId,
                target.worktreePath,
                baseRef,
                target.connectionId,
                target.pushTarget,
                { runtimeTarget: target.target }
              )
              // Main reports the upstream tip only when this rebase integrated it, so only then hide Pull.
              // The store is the active worktree's; another target's rebase must not touch its marker.
              if (targetIsActiveWorktree) {
                operationStore.setState({
                  orcaRebase: orcaRebaseMarkerFromResult(branchName, result)
                })
              }
              return { status: 'ok' }
            }
            await syncBranch(...branch, {
              runtimeTarget: target.target,
              ...(memberReview && memberReview.memberRootPath === target.worktreePath
                ? {
                    reviewedPush: () =>
                      memberReview.refreshAndPush({ pushTarget: target.pushTarget })
                  }
                : {})
            })
            retireOrcaRebaseMarker()
            if (operationStore.getState().remoteActionSequence === sequence) {
              operationStore.setState({ remoteActionError: null })
            }
            return { status: 'ok' }
          } catch (error) {
            // Keep failures inline after dropdowns close; store actions already own the toast.
            if (operationStore.getState().remoteActionSequence !== sequence) {
              return { status: 'superseded' }
            }
            const actionError = describeRemoteActionError(kind, error, {
              branchName: failureBranchName,
              entrySnapshot: recoveryEntrySnapshot,
              sequence,
              worktreePath: target.worktreePath
            })
            recordFailedRemoteAction(operationStore, target.worktreeId, actionError)
            return { status: 'failed', error: actionError }
          }
        },
        () => {
          if (!options?.target) {
            refreshSourceControlAfterRemoteAction({
              worktreeId: target.worktreeId,
              refreshGitStatus: refreshActiveGitStatusAfterMutation,
              refreshBranchCompare: refreshBranchCompareRef.current,
              refreshGitHistory: refreshGitHistoryRef.current
            })
          }
        }
      )
    },
    [
      scope,
      memberReview,
      activeRepoTarget,
      activeWorktreeId,
      head,
      displayedUpstream,
      branchName,
      fetchBranch,
      fastForwardBranch,
      effectiveBaseRef,
      grouped.staged,
      grouped.unstaged,
      grouped.untracked,
      operationStore,
      pullBranch,
      pushBranch,
      rebaseFromBase,
      refreshActiveGitStatusAfterMutation,
      refreshBranchCompareRef,
      refreshGitHistoryRef,
      reviewPushTarget,
      syncBranch,
      worktreePath
    ]
  )

  return { runRemoteAction }
}

export type SourceControlRemoteActionRunner = ReturnType<typeof useSourceControlRemoteActionRunner>
