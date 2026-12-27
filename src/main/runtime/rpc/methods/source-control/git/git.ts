import { GIT_STATUS_METHODS } from './git-status-methods'
import { GIT_COMMIT_ACTION_METHODS } from './git-commit-action-methods'
import { defineMethod, notShared } from '../../../core'
import { rememberClientWrite } from '../../client-writes/client-write-answers'
import { GIT_LOCAL_BASE_BRANCH_SYNC_METHODS } from './git-local-base-branch-sync-methods'
import { GIT_COMMIT_MESSAGE_GENERATION_METHODS } from './git-commit-message-generation-methods'
import { GIT_BRANCH_METHODS } from './git-branch-methods'
import { GIT_DIFF_METHODS } from './git-diff-methods'
import { GIT_REMOTE_METHODS } from './git-remote-methods'
import { GIT_REMOTE_URL_METHODS } from './git-remote-url-methods'
import {
  GitAbortOperation,
  GitBranchCompare,
  GitBulkDiscard,
  GitBulkPaths,
  GitBulkStage,
  GitCheckIgnored,
  GitCheckout,
  GitCommit,
  GitCommitCompare,
  GitContinueRebase,
  GitFilePath,
  GitResolveConflict,
  GitForkSync,
  GitHistory,
  GitLocalBranches,
  GitRefs,
  GitPush,
  GitRebaseFromBase,
  GitTargetedRemote,
  WorktreeSelector
} from '../../../../../../shared/rpc-contract/source-control/git-params'
import { defineGitUserActMethod } from './git-user-act-method'

export const GIT_METHODS = [
  ...GIT_STATUS_METHODS,
  ...GIT_LOCAL_BASE_BRANCH_SYNC_METHODS,
  defineMethod({
    name: 'git.checkIgnored',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitCheckIgnored,
    handler: async (params, { runtime }) =>
      runtime.checkRuntimeGitIgnoredPaths(params.worktree, params.paths)
  }),
  defineMethod({
    name: 'git.refs',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitRefs,
    handler: async (params, { runtime }) =>
      runtime.getRuntimeGitRefs(params.worktree, params.query, params.repoPath)
  }),
  defineMethod({
    name: 'git.history',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitHistory,
    handler: async (params, { runtime }) =>
      runtime.getRuntimeGitHistory(
        params.worktree,
        {
          limit: params.limit,
          baseRef: params.baseRef,
          branchOnly: params.branchOnly,
          branchListOnly: params.branchListOnly,
          includeStatistics: params.includeStatistics,
          refs: params.refs,
          historyToken: params.historyToken,
          skip: params.skip
        },
        params.wakeWslDistro === true,
        params.repoPath
      )
  }),
  defineMethod({
    name: 'git.mutationInFlight',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeSelector,
    handler: async (params, { runtime }) => runtime.getRuntimeGitMutationInFlight(params.worktree)
  }),
  defineGitUserActMethod({
    name: 'git.abortMerge',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitAbortOperation,
    handler: async (params, { runtime }) =>
      runtime.abortRuntimeGitMerge(params.worktree, {
        expectedRunIdentity: params.expectedRunIdentity
      })
  }),
  defineGitUserActMethod({
    name: 'git.completeMerge',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeSelector,
    handler: async (params, { runtime }) => runtime.completeRuntimeGitMerge(params.worktree)
  }),
  defineGitUserActMethod({
    name: 'git.abortRebase',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitAbortOperation,
    handler: async (params, { runtime }) =>
      runtime.abortRuntimeGitRebase(params.worktree, {
        expectedRunIdentity: params.expectedRunIdentity
      })
  }),
  defineMethod({
    name: 'git.continueRebase',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitContinueRebase,
    handler: async (params, { runtime }) => {
      const run = () =>
        runtime.continueRuntimeGitRebase(params.worktree, params.action, {
          expected: params.expected
        })
      // An effect sends `inspect` unasked, so it stays passive; Continue and Skip are user acts.
      return params.action === 'inspect'
        ? run()
        : runtime.runRuntimeGitUserAct(params.worktree, run)
    }
  }),
  defineMethod({
    name: 'git.rebaseAutoStash',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeSelector,
    handler: async (params, { runtime }) => runtime.readRuntimeGitRebaseAutoStash(params.worktree)
  }),
  ...GIT_COMMIT_ACTION_METHODS,
  defineGitUserActMethod({
    name: 'git.checkout',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitCheckout,
    handler: async (params, { runtime }) =>
      runtime.checkoutRuntimeGitBranch(params.worktree, params.branch, params.detached)
  }),
  defineMethod({
    name: 'git.localBranches',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitLocalBranches,
    handler: async (params, { runtime }) =>
      runtime.listRuntimeGitLocalBranches(params.worktree, params.wakeWslDistro === true)
  }),
  ...GIT_BRANCH_METHODS,
  ...GIT_DIFF_METHODS,
  defineMethod({
    name: 'git.branchCompare',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitBranchCompare,
    handler: async (params, { runtime }) =>
      runtime.getRuntimeGitBranchCompare(params.worktree, params.baseRef, params.admissionTier)
  }),
  defineMethod({
    name: 'git.commitCompare',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitCommitCompare,
    handler: async (params, { runtime }) =>
      runtime.getRuntimeGitCommitCompare(
        params.worktree,
        params.commitId,
        params.wakeWslDistro === true,
        params.repoPath
      )
  }),
  defineGitUserActMethod({
    name: 'git.fetch',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitTargetedRemote,
    handler: async (params, { runtime }) =>
      runtime.fetchRuntimeGit(params.worktree, params.pushTarget, params.forSync)
  }),
  // Not a user act: safe-auto fork sync sends this on every catalog load.
  defineMethod({
    name: 'git.forkSync',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitForkSync,
    handler: async (params, { runtime }) =>
      runtime.syncRuntimeGitForkDefaultBranch(
        params.worktree,
        params.expectedUpstream,
        params.background
      )
  }),
  defineGitUserActMethod({
    name: 'git.pull',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitTargetedRemote,
    handler: async (params, { runtime }) =>
      runtime.pullRuntimeGit(params.worktree, params.pushTarget, params.afterFetch)
  }),
  defineGitUserActMethod({
    name: 'git.fastForward',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitTargetedRemote,
    handler: async (params, { runtime }) =>
      params.pushTarget === undefined
        ? runtime.fastForwardRuntimeGit(params.worktree)
        : runtime.fastForwardRuntimeGit(params.worktree, params.pushTarget)
  }),
  defineGitUserActMethod({
    name: 'git.rebaseFromBase',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitRebaseFromBase,
    handler: async (params, { runtime }) =>
      runtime.rebaseRuntimeGitFromBase(params.worktree, params.baseRef)
  }),
  defineGitUserActMethod({
    name: 'git.push',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitPush,
    handler: async (params, { runtime }) =>
      runtime.pushRuntimeGit(
        params.worktree,
        params.publish,
        params.pushTarget,
        params.forceWithLease
      )
  }),
  defineGitUserActMethod({
    name: 'git.commit',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitCommit,
    handler: (params, context) =>
      rememberClientWrite('git.commit', params.clientWriteId, context, () =>
        context.runtime.commitRuntimeGit(params.worktree, params.message, params.repoPath)
      )
  }),
  ...GIT_COMMIT_MESSAGE_GENERATION_METHODS,
  defineGitUserActMethod({
    name: 'git.stage',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitFilePath,
    handler: async (params, { runtime }) =>
      runtime.stageRuntimeGitPath(params.worktree, params.filePath)
  }),
  defineGitUserActMethod({
    name: 'git.bulkStage',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitBulkStage,
    handler: async ({ worktree, filePaths, scope, repoPath }, { runtime }) =>
      runtime.bulkStageRuntimeGitPaths(worktree, filePaths, scope, repoPath)
  }),
  defineGitUserActMethod({
    name: 'git.resolveConflict',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitResolveConflict,
    handler: async (params, { runtime }) =>
      runtime.resolveRuntimeGitConflict(params.worktree, params.filePath, params.resolution)
  }),
  defineGitUserActMethod({
    name: 'git.unstage',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitFilePath,
    handler: async (params, { runtime }) =>
      runtime.unstageRuntimeGitPath(params.worktree, params.filePath)
  }),
  defineGitUserActMethod({
    name: 'git.bulkUnstage',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitBulkPaths,
    handler: async ({ worktree, filePaths, repoPath }, { runtime }) =>
      runtime.bulkUnstageRuntimeGitPaths(worktree, filePaths, repoPath)
  }),
  defineGitUserActMethod({
    name: 'git.discard',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitFilePath,
    handler: async (params, { runtime }) =>
      runtime.discardRuntimeGitPath(params.worktree, params.filePath)
  }),
  defineGitUserActMethod({
    name: 'git.bulkDiscard',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitBulkDiscard,
    handler: async ({ worktree, filePaths, stagedPaths, repoPath }, { runtime }) =>
      runtime.bulkDiscardRuntimeGitPaths(worktree, filePaths, stagedPaths, repoPath)
  }),
  ...GIT_REMOTE_METHODS,
  ...GIT_REMOTE_URL_METHODS
]
