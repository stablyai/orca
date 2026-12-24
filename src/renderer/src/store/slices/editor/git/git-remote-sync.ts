import type { EditorSlice } from '../types/editor-slice'
import { gitOperationExecutionHostId, resolveGitOperationTarget } from './git-operation-target'
import { toast } from 'sonner'
import { refreshUpstreamAfterRemoteMutation } from './git-remote-mutation-upstream-refresh'
import { warnPullAutostashConflict } from './git-pull-autostash-warning'
import { beginRemoteMutationUpstreamRefresh } from '@/components/right-sidebar/source-control/sync/git-status-refresh-ordering'
import { localizedDivergedTwinsNextStep } from '@/components/right-sidebar/source-control/review/source-control-primary-action'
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
  SyncRequiresReviewError,
  markSyncPushStageError,
  resolveRemoteOperationErrorMessage
} from '@/lib/source-control/remote/source-control-remote-error'
import { recordGitRemote, recordGitRemoteError } from '@/diagnostics/telemetry/workflow-outcomes'
import type { GitRemoteOutcomeStage } from '../../../../../../shared/telemetry/schemas/telemetry-workflow-outcome-schemas'
import {
  hasUpstreamPatchIdCollision,
  shouldForcePushWithLeaseForUpstream
} from '../../../../../../shared/git/remotes/git-upstream-status'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createGitRemoteSync(
  _set: AppStoreSet,
  get: AppStoreGet
): Pick<EditorSlice, 'syncBranch' | 'rebaseFromBase' | 'fetchBranch'> {
  return {
    syncBranch: async (worktreeId, worktreePath, connectionId, pushTarget, options) => {
      const runtimeTarget = resolveGitOperationTarget(get(), worktreeId, options)
      const endRemoteOperation = get().beginRemoteOperation('sync', worktreeId)
      let stage: GitRemoteOutcomeStage = 'fetch'
      let inPushStage = false
      let autostashConflict = false
      let recordedOutcome = false
      try {
        const context = { target: runtimeTarget, worktreeId, worktreePath, connectionId }
        await fetchRuntimeGit(context, pushTarget, true)
        stage = 'upstream'
        const upstreamStatusBeforePull = await getRuntimeGitUpstreamStatus(context, pushTarget)
        // Under pull.ff=only, Pull refuses the twin merge with Git's own error instead.
        const divergedTwins =
          hasUpstreamPatchIdCollision(upstreamStatusBeforePull) &&
          upstreamStatusBeforePull.pullFastForwardOnly !== true
        if (shouldForcePushWithLeaseForUpstream(upstreamStatusBeforePull) || divergedTwins) {
          // Keep the comparison that stopped Sync even if a pre-fetch poll finishes later.
          beginRemoteMutationUpstreamRefresh(worktreeId)
          get().setUpstreamStatus(worktreeId, upstreamStatusBeforePull)
          recordedOutcome = true
          const reason = divergedTwins ? 'diverged_twins' : 'force_push_required'
          recordGitRemote(get().settings?.telemetry, 'sync', 'upstream', 'blocked', reason)
          throw new SyncRequiresReviewError(
            divergedTwins
              ? localizedDivergedTwinsNextStep('pull', upstreamStatusBeforePull.upstreamName)
              : undefined
          )
        }
        stage = 'pull'
        autostashConflict =
          (await pullRuntimeGit(context, pushTarget, true)).autostashConflict === true
        // Skip a no-op push after a pure fast-forward; only ahead count is read here.
        stage = 'upstream'
        const upstreamStatus = await getRuntimeGitUpstreamStatus(context, pushTarget, {
          divergedProbeMode: 'fast'
        })
        if (upstreamStatus.ahead > 0) {
          inPushStage = true
          stage = 'push'
          await (options?.reviewedPush
            ? options.reviewedPush()
            : pushRuntimeGit(context, { pushTarget }))
        }
        recordedOutcome = true
        const doneStage = inPushStage ? 'push' : 'pull'
        recordGitRemote(get().settings?.telemetry, 'sync', doneStage, 'success', autostashConflict)
      } catch (error) {
        if (!recordedOutcome) {
          recordGitRemoteError(get().settings?.telemetry, 'sync', stage, error)
        }
        toast.error(
          resolveRemoteOperationErrorMessage(error, { isSync: true, isSyncPushStage: inPushStage })
        )
        throw inPushStage ? markSyncPushStageError(error) : error
      } finally {
        endRemoteOperation()
        // The pull already landed, so a later push failure must not hide where the edits went.
        if (autostashConflict) {
          warnPullAutostashConflict()
        }
      }
      void refreshUpstreamAfterRemoteMutation(get, {
        runtimeTarget,
        worktreeId,
        worktreePath,
        connectionId,
        pushTarget
      })
      if (inPushStage) {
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
