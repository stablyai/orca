import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'
import { gitOperationExecutionHostId, resolveGitOperationTarget } from './git-operation-target'
import { toast } from 'sonner'
import { refreshUpstreamAfterRemoteMutation } from './git-remote-mutation-upstream-refresh'
import { translate } from '@/i18n/i18n'
import type { RebaseFromBaseResult } from '../../../../../../shared/git/status/git-status-types'
import {
  fetchRuntimeGit,
  getRuntimeGitUpstreamStatus,
  pullRuntimeGit,
  pushRuntimeGit,
  rebaseRuntimeGitFromBase
} from '@/runtime/source-control/git/runtime-git-sync-client'
import {
  markSyncPushStageError,
  resolveRemoteOperationErrorMessage
} from '@/lib/source-control/remote/source-control-remote-error'
import { shouldForcePushWithLeaseForUpstream } from '../../../../../../shared/git/remotes/git-upstream-status'

export function createGitRemoteSync(
  _set: EditorSet,
  get: EditorGet
): Pick<EditorSlice, 'syncBranch' | 'rebaseFromBase' | 'fetchBranch'> {
  return {
    syncBranch: async (worktreeId, worktreePath, connectionId, pushTarget, options) => {
      const runtimeTarget = resolveGitOperationTarget(get(), worktreeId, options)
      // Why: like pushBranch — fire-and-forget the post-op upstream refresh so the primary button label rotates immediately.
      const endRemoteOperation = get().beginRemoteOperation('sync', worktreeId)
      // Why: the inner push stage toasts as Sync and marks the error so the outer catch skips toasting, avoiding a double-toast.
      let pushStageToastShown = false
      let pushed = false
      try {
        const context = { target: runtimeTarget, worktreeId, worktreePath, connectionId }
        await fetchRuntimeGit(context, pushTarget)
        const upstreamStatusBeforePull = await getRuntimeGitUpstreamStatus(context, pushTarget)
        if (shouldForcePushWithLeaseForUpstream(upstreamStatusBeforePull)) {
          try {
            await pushRuntimeGit(context, { pushTarget, forceWithLease: true })
            pushed = true
          } catch (error) {
            toast.error(
              resolveRemoteOperationErrorMessage(error, {
                isSync: true,
                isSyncPushStage: true
              })
            )
            pushStageToastShown = true
            throw markSyncPushStageError(error)
          }
        } else {
          await pullRuntimeGit(context, pushTarget)
          // Why: push only if the pull left local commits ahead of the remote; skip the no-op push after a pure fast-forward.
          const upstreamStatus = await getRuntimeGitUpstreamStatus(context, pushTarget)
          if (upstreamStatus.ahead > 0) {
            try {
              await pushRuntimeGit(context, { pushTarget })
              pushed = true
            } catch (error) {
              // Why: frame as Sync, not the inner push — the user clicked Sync and didn't directly invoke this push.
              toast.error(
                resolveRemoteOperationErrorMessage(error, {
                  isSync: true,
                  isSyncPushStage: true
                })
              )
              pushStageToastShown = true
              throw markSyncPushStageError(error)
            }
          }
        }
      } catch (error) {
        if (!pushStageToastShown) {
          // Why: frame fetch/pull/upstream failures as "Sync failed..." since the user invoked Sync, not the inner step.
          toast.error(resolveRemoteOperationErrorMessage(error, { isSync: true }))
        }
        throw error
      } finally {
        endRemoteOperation()
      }
      void refreshUpstreamAfterRemoteMutation(get, {
        runtimeTarget,
        worktreeId,
        worktreePath,
        connectionId,
        pushTarget
      })
      if (pushed) {
        const refreshGitHubForWorktree = get().refreshGitHubForWorktree
        if (typeof refreshGitHubForWorktree === 'function') {
          refreshGitHubForWorktree(
            worktreeId,
            gitOperationExecutionHostId(runtimeTarget, connectionId)
          )
        }
      }
    },
    rebaseFromBase: async (
      worktreeId,
      worktreePath,
      baseRef,
      connectionId,
      pushTarget,
      options
    ) => {
      const runtimeTarget = resolveGitOperationTarget(get(), worktreeId, options)
      const endRemoteOperation = get().beginRemoteOperation('rebase', worktreeId)
      let result: RebaseFromBaseResult
      try {
        result = await rebaseRuntimeGitFromBase(
          { target: runtimeTarget, worktreeId, worktreePath, connectionId },
          baseRef
        )
      } catch (error) {
        toast.error(resolveRemoteOperationErrorMessage(error, { isRebase: true }))
        throw error
      } finally {
        endRemoteOperation()
      }
      void refreshUpstreamAfterRemoteMutation(get, {
        runtimeTarget,
        worktreeId,
        worktreePath,
        connectionId,
        pushTarget
      })
      const refreshGitHubForWorktree = get().refreshGitHubForWorktree
      if (typeof refreshGitHubForWorktree === 'function') {
        refreshGitHubForWorktree(
          worktreeId,
          gitOperationExecutionHostId(runtimeTarget, connectionId)
        )
      }
      if (result.autostashConflict) {
        // The rebase landed, so this is not a failure, but it is not a clean success either.
        toast.warning(
          translate(
            'auto.components.right.sidebar.SourceControl.rebaseAutostashConflict',
            "Rebased. Your uncommitted changes didn't reapply cleanly; they're saved in the stash."
          )
        )
      }
      return result
    },
    fetchBranch: async (worktreeId, worktreePath, connectionId, pushTarget, options) => {
      const runtimeTarget = resolveGitOperationTarget(get(), worktreeId, options)
      // Why: like pushBranch — fire-and-forget the upstream refresh after the busy flag clears so new ahead/behind counts surface.
      const endRemoteOperation = get().beginRemoteOperation('fetch', worktreeId)
      try {
        await fetchRuntimeGit(
          { target: runtimeTarget, worktreeId, worktreePath, connectionId },
          pushTarget
        )
      } catch (error) {
        toast.error(resolveRemoteOperationErrorMessage(error, { isFetch: true }))
        throw error
      } finally {
        endRemoteOperation()
      }
      void refreshUpstreamAfterRemoteMutation(get, {
        runtimeTarget,
        worktreeId,
        worktreePath,
        connectionId,
        pushTarget
      })
    }
  }
}
