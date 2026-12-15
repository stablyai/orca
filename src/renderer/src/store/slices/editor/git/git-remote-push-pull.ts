import { renderPullError } from '@/lib/source-control/remote/render-pull-error'
import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'
import { gitOperationExecutionHostId, resolveGitOperationTarget } from './git-operation-target'
import { toast } from 'sonner'
import { refreshUpstreamAfterRemoteMutation } from './git-remote-mutation-upstream-refresh'
import {
  fetchRuntimeGit,
  pullRuntimeGit,
  pushRuntimeGit,
  fastForwardRuntimeGit
} from '@/runtime/source-control/git/runtime-git-sync-client'
import {
  isNonFastForwardRemoteError,
  resolveRemoteOperationErrorMessage
} from '@/lib/source-control/remote/source-control-remote-error'

export function createGitRemotePushPull(
  _set: EditorSet,
  get: EditorGet
): Pick<EditorSlice, 'pushBranch' | 'pullBranch' | 'fastForwardBranch'> {
  return {
    pushBranch: async (
      worktreeId,
      worktreePath,
      publish = false,
      connectionId,
      pushTarget,
      options = {}
    ) => {
      const runtimeTarget = resolveGitOperationTarget(get(), worktreeId, options)
      // Refresh upstream without awaiting so compound flows stay fast while button labels update before the 3s poll.
      const endRemoteOperation = get().beginRemoteOperation(
        publish ? 'publish' : options.forceWithLease === true ? 'force_push' : 'push',
        worktreeId
      )
      let shouldRefreshAfterRejectedPush = false
      try {
        await pushRuntimeGit(
          { target: runtimeTarget, worktreeId, worktreePath, connectionId },
          { publish, pushTarget, forceWithLease: options.forceWithLease }
        )
      } catch (error) {
        shouldRefreshAfterRejectedPush = isNonFastForwardRemoteError(error)
        toast.error(
          resolveRemoteOperationErrorMessage(error, {
            publish,
            isPush: !publish && options.forceWithLease !== true,
            isForcePush: !publish && options.forceWithLease === true
          })
        )
        throw error
      } finally {
        endRemoteOperation()
        if (shouldRefreshAfterRejectedPush) {
          const context = { target: runtimeTarget, worktreeId, worktreePath, connectionId }
          // Why: the rejected push proved the branch moved; fetch first so legacy base-tracking worktrees discover origin/<branch>, then refresh ahead/behind.
          void fetchRuntimeGit(context, pushTarget)
            .catch(() => undefined)
            .then(() =>
              refreshUpstreamAfterRemoteMutation(get, {
                runtimeTarget,
                worktreeId,
                worktreePath,
                connectionId,
                pushTarget
              })
            )
        }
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
    },
    pullBranch: async (worktreeId, worktreePath, connectionId, pushTarget, options) => {
      const runtimeTarget = resolveGitOperationTarget(get(), worktreeId, options)
      const endRemoteOperation = get().beginRemoteOperation('pull', worktreeId)
      try {
        await pullRuntimeGit(
          { target: runtimeTarget, worktreeId, worktreePath, connectionId },
          pushTarget
        )
      } catch (error) {
        toast.error(renderPullError(resolveRemoteOperationErrorMessage(error)))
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
    },
    fastForwardBranch: async (worktreeId, worktreePath, connectionId, pushTarget, options) => {
      const runtimeTarget = resolveGitOperationTarget(get(), worktreeId, options)
      const endRemoteOperation = get().beginRemoteOperation('fast_forward', worktreeId)
      try {
        await fastForwardRuntimeGit(
          { target: runtimeTarget, worktreeId, worktreePath, connectionId },
          pushTarget
        )
      } catch (error) {
        toast.error(resolveRemoteOperationErrorMessage(error, { isFastForward: true }))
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
    }
  }
}
