import { reviewedPushLease, verifyMemberProof } from '../panel/verify-member-proof'
import { useTaskFolderMemberReview, type MemberProof } from '../panel/task-folder-member-review'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import { useCallback } from 'react'
import { sourceControlConnectionId, useSourceControlScope } from '../panel/worktree-scope'
import { isSyncPushStageError } from '@/lib/source-control/remote/source-control-remote-error'
import {
  captureSourceControlRecoveryEntrySnapshot,
  type SourceControlActionError
} from './action-error'
import type { SourceControlOperationTarget } from '../listing/operation-target'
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
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { runGitRemoteOutcome } from '@/diagnostics/telemetry/workflow-outcomes'

export type SourceControlRemoteActionKind =
  | 'push'
  | 'force_push'
  | 'pull'
  | 'fast_forward'
  | 'sync'
  | 'fetch'
  | 'publish'
  | 'rebase'

// Distinguish failures from supersession/no-ops so Create PR cannot treat supersession as destructive failure.
export type RunRemoteActionResult =
  | { status: 'ok'; autostashConflict?: boolean }
  | { status: 'failed'; error: SourceControlActionError }
  | { status: 'superseded' }
  | { status: 'skipped' }

export function remoteActionCompletionStatus(
  sequence: number,
  currentSequence: number
): 'ok' | 'superseded' {
  return sequence === currentSequence ? 'ok' : 'superseded'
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
      const memberPush =
        (kind === 'publish' || kind === 'push' || kind === 'force_push') &&
        memberReview?.memberRootPath === target.worktreePath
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
      const recoveryEntrySnapshot = captureSourceControlRecoveryEntrySnapshot(entries)
      const failureBranchName = targetIsActiveWorktree ? branchName || null : null
      const isSuperseded = (): boolean =>
        remoteActionCompletionStatus(sequence, operationStore.getState().remoteActionSequence) ===
        'superseded'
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
            if (kind === 'publish' || kind === 'push' || kind === 'force_push') {
              if (memberPush && memberReview) {
                const op = kind === 'force_push' ? 'force_push' : 'push'
                const end = appStoreActions.beginRemoteOperation(kind, target.worktreeId)
                const tel = () => useAppStore.getState().settings?.telemetry
                await runGitRemoteOutcome(tel, op, (markPush) =>
                  runWithFinally(async () => {
                    const proof = options?.memberProof ?? memberReview.capture?.()
                    if (proof && !options?.target && !options?.memberProof) {
                      const opts = { kind: 'push' as const, upstream: displayedUpstream }
                      await verifyMemberProof(proof, target, head, branchName, entries, opts)
                    }
                    const forceWithLease =
                      kind === 'force_push' ? reviewedPushLease(displayedUpstream) : false
                    markPush()
                    const req = {
                      pushTarget: target.pushTarget,
                      forceWithLease,
                      setUpstream: kind === 'publish'
                    }
                    await memberReview.push(req, proof)
                  }, end)
                )
              } else {
                await pushBranch(
                  target.worktreeId,
                  target.worktreePath,
                  kind === 'publish',
                  target.connectionId,
                  target.pushTarget,
                  {
                    ...(kind === 'force_push' ? { forceWithLease: true } : {}),
                    runtimeTarget: target.target
                  }
                )
              }
              if (isSuperseded()) {
                return { status: 'superseded' }
              }
              retireOrcaRebaseMarker()
              return { status: 'ok' }
            }
            if (kind === 'pull') {
              await pullBranch(
                target.worktreeId,
                target.worktreePath,
                target.connectionId,
                target.pushTarget,
                { runtimeTarget: target.target }
              )
              if (isSuperseded()) {
                return { status: 'superseded' }
              }
              retireOrcaRebaseMarker()
              return { status: 'ok' }
            }
            if (kind === 'fast_forward') {
              const result = await fastForwardBranch(
                target.worktreeId,
                target.worktreePath,
                target.connectionId,
                target.pushTarget,
                { runtimeTarget: target.target }
              )
              if (isSuperseded()) {
                return { status: 'superseded' }
              }
              retireOrcaRebaseMarker()
              return { status: 'ok', autostashConflict: result.autostashConflict === true }
            }
            if (kind === 'fetch') {
              await fetchBranch(
                target.worktreeId,
                target.worktreePath,
                target.connectionId,
                target.pushTarget,
                { runtimeTarget: target.target }
              )
              return isSuperseded() ? { status: 'superseded' } : { status: 'ok' }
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
              if (isSuperseded()) {
                return { status: 'superseded' }
              }
              // Main reports the upstream tip only when this rebase integrated it, so only then hide Pull.
              // The store is the active worktree's; another target's rebase must not touch its marker.
              if (targetIsActiveWorktree) {
                operationStore.setState({
                  orcaRebase: orcaRebaseMarkerFromResult(branchName, result)
                })
              }
              return { status: 'ok' }
            }
            await syncBranch(
              target.worktreeId,
              target.worktreePath,
              target.connectionId,
              target.pushTarget,
              {
                runtimeTarget: target.target,
                ...(memberReview && memberReview.memberRootPath === target.worktreePath
                  ? {
                      reviewedPush: () =>
                        memberReview.refreshAndPush({ pushTarget: target.pushTarget })
                    }
                  : {})
              }
            )
            if (isSuperseded()) {
              return { status: 'superseded' }
            }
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
            const actionError: SourceControlActionError = {
              kind,
              message: resolveRemoteActionError(kind, error),
              rawError: errorMessage(error),
              syncPushStage: kind === 'sync' ? isSyncPushStageError(error) : false,
              branchName: failureBranchName,
              worktreePath: target.worktreePath,
              entriesSnapshot: recoveryEntrySnapshot.entries,
              entriesSnapshotTotalCount: recoveryEntrySnapshot.totalCount,
              sequence
            }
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
