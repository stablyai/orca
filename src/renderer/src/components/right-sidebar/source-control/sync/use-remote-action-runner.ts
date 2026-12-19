import { useCallback } from 'react'
import { sourceControlConnectionId, useSourceControlScope } from '../panel/worktree-scope'
import { isSyncPushStageError } from '@/lib/source-control/remote/source-control-remote-error'
import { shouldForcePushWithLeaseForUpstream } from '../../../../../../shared/git/remotes/git-upstream-status'
import {
  captureSourceControlRecoveryEntrySnapshot,
  type SourceControlActionError,
  type SourceControlRecoveryStatusEntry
} from './action-error'
import type { SourceControlCommitAction } from '../commit/use-commit-action'
import type { SourceControlOperationTarget } from '../listing/operation-target'
import type { SourceControlFileListing } from '../listing/use-file-listing'
import type { SourceControlStoreActions } from '../listing/use-store-actions'
import type { SourceControlWorktreeContext } from '../listing/use-worktree-context'
import { beginRebaseRun } from '../panel/worktree-operation-store'
import type { SourceControlWorktreeOperationState } from '../panel/use-worktree-operation-state'
import { refreshSourceControlAfterRemoteAction, resolveRemoteActionError } from './remote-refresh'
import { orcaRebaseMarkerFromResult } from './orca-rebase-marker'
import type { SourceControlStatusRefresh } from './use-status-refresh'
import { runWithFinally } from '@/lib/run-with-finally'
import { useConfirmForcePush } from './use-confirm-force-push'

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
  | { status: 'cancelled' }

/** Store slices own failure toasts; swallow remote-action errors here. */
export function useSourceControlRemoteActionRunner({
  activeRepoTarget,
  activeWorktree,
  activeWorktreeId,
  branchName,
  effectiveBaseRef,
  fastForwardBranch,
  fetchBranch,
  grouped,
  handleCommit,
  operationStore,
  pullBranch,
  pushBranch,
  rebaseFromBase,
  refreshActiveGitStatusAfterMutation,
  refreshBranchCompareRef,
  refreshGitHistoryRef,
  remoteStatus,
  remoteStatusForActions,
  syncBranch,
  worktreePath
}: {
  activeRepoTarget: SourceControlWorktreeContext['activeRepoTarget']
  activeWorktree: SourceControlWorktreeContext['activeWorktree']
  activeWorktreeId: string | null
  branchName: string
  effectiveBaseRef: string | null
  fastForwardBranch: SourceControlStoreActions['fastForwardBranch']
  fetchBranch: SourceControlStoreActions['fetchBranch']
  grouped: SourceControlFileListing['grouped']
  handleCommit: SourceControlCommitAction['handleCommit']
  operationStore: SourceControlWorktreeOperationState['operationStore']
  pullBranch: SourceControlStoreActions['pullBranch']
  pushBranch: SourceControlStoreActions['pushBranch']
  rebaseFromBase: SourceControlStoreActions['rebaseFromBase']
  refreshActiveGitStatusAfterMutation: SourceControlStatusRefresh['refreshActiveGitStatusAfterMutation']
  refreshBranchCompareRef: React.RefObject<() => Promise<void>>
  refreshGitHistoryRef: React.RefObject<() => Promise<void>>
  remoteStatus: SourceControlWorktreeContext['remoteStatus']
  remoteStatusForActions: SourceControlWorktreeContext['remoteStatus']
  syncBranch: SourceControlStoreActions['syncBranch']
  worktreePath: string | null
}) {
  const scope = useSourceControlScope()
  const confirmForcePush = useConfirmForcePush()
  const runRemoteAction = useCallback(
    async (
      kind: SourceControlRemoteActionKind,
      options?: {
        target?: SourceControlOperationTarget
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
              pushTarget: activeWorktree?.pushTarget
            }
          : null)
      if (!target) {
        return { status: 'skipped' }
      }
      // Asked before any sequence, error or busy change, so Cancel leaves the panel untouched.
      const branch = target.worktreeId === activeWorktreeId ? branchName : undefined
      const confirmRequest = { ...target, runtimeTarget: target.target, branch }
      if (kind === 'force_push' && !(await confirmForcePush(confirmRequest))) {
        return { status: 'cancelled' }
      }
      const sequence = operationStore.getState().remoteActionSequence + 1
      operationStore.setState({ remoteActionSequence: sequence, remoteActionError: null })
      const endRebaseRun =
        kind === 'rebase' && !options?.target ? beginRebaseRun(operationStore, branchName) : null
      const targetIsActiveWorktree = target.worktreeId === activeWorktreeId
      const recoveryEntrySnapshot = captureSourceControlRecoveryEntrySnapshot(
        targetIsActiveWorktree
          ? ([
              ...grouped.staged,
              ...grouped.unstaged,
              ...grouped.untracked
            ] satisfies SourceControlRecoveryStatusEntry[])
          : []
      )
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
            if (kind === 'publish') {
              await pushBranch(
                target.worktreeId,
                target.worktreePath,
                true,
                target.connectionId,
                target.pushTarget,
                { runtimeTarget: target.target }
              )
              retireOrcaRebaseMarker()
              return { status: 'ok' }
            }
            if (kind === 'push' || kind === 'force_push') {
              // Plain Push never escalates to force; only an explicit Force Push sends the lease.
              await pushBranch(
                target.worktreeId,
                target.worktreePath,
                false,
                target.connectionId,
                target.pushTarget,
                {
                  ...(kind === 'force_push' ? { forceWithLease: true } : {}),
                  runtimeTarget: target.target
                }
              )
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
            await syncBranch(
              target.worktreeId,
              target.worktreePath,
              target.connectionId,
              target.pushTarget,
              {
                runtimeTarget: target.target
              }
            )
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
              rawError: error instanceof Error ? error.message : String(error),
              syncPushStage: kind === 'sync' ? isSyncPushStageError(error) : false,
              branchName: failureBranchName,
              worktreePath: target.worktreePath,
              entriesSnapshot: recoveryEntrySnapshot.entries,
              entriesSnapshotTotalCount: recoveryEntrySnapshot.totalCount,
              sequence
            }
            operationStore.setState({ remoteActionError: actionError })
            return { status: 'failed', error: actionError }
          }
        },
        () => {
          if (!options?.target) {
            refreshSourceControlAfterRemoteAction({
              worktreeId: target.worktreeId,
              // Only this read says whether Git finished or stopped, so the rebase shows until then.
              refreshGitStatus: () => refreshActiveGitStatusAfterMutation().finally(endRebaseRun),
              refreshBranchCompare: refreshBranchCompareRef.current,
              refreshGitHistory: refreshGitHistoryRef.current
            })
          }
        }
      )
    },
    [
      scope,
      confirmForcePush,
      activeRepoTarget,
      activeWorktree?.pushTarget,
      activeWorktreeId,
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
      syncBranch,
      worktreePath
    ]
  )

  // Run remote follow-ups only after commit succeeds.
  const runCompoundCommitAction = useCallback(
    async (remoteKind: 'push' | 'sync'): Promise<void> => {
      const ok = await handleCommit()
      if (!ok) {
        return
      }
      // Commit & Force Push retains remoteKind push; select the explicit lease-force path.
      if (
        remoteKind === 'push' &&
        shouldForcePushWithLeaseForUpstream(remoteStatusForActions ?? remoteStatus)
      ) {
        await runRemoteAction('force_push')
        return
      }
      await runRemoteAction(remoteKind)
    },
    [handleCommit, remoteStatus, remoteStatusForActions, runRemoteAction]
  )

  return { runCompoundCommitAction, runRemoteAction }
}

export type SourceControlRemoteActionRunner = ReturnType<typeof useSourceControlRemoteActionRunner>
