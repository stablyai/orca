import { GIT_STATUS_METHODS } from './git-status-methods'
import { GIT_COMMIT_ACTION_METHODS } from './git-commit-action-methods'
import { defineMethod } from '../../../core'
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
    permission: 'workspace',
    share: 'not-shared',
    params: GitCheckIgnored,
    handler: async (params, { runtime }) =>
      runtime.checkRuntimeGitIgnoredPaths(params.worktree, params.paths)
  }),
  defineMethod({
    name: 'git.refs',
    permission: 'workspace',
    share: 'not-shared',
    params: GitRefs,
    handler: async (params, { runtime }) =>
      runtime.getRuntimeGitRefs(params.worktree, params.query, params.repoPath)
  }),
  defineMethod({
    name: 'git.history',
    permission: 'workspace',
    share: 'not-shared',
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
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeSelector,
    handler: async (params, { runtime }) => runtime.getRuntimeGitMutationInFlight(params.worktree)
  }),
  defineGitUserActMethod({
    name: 'git.abortMerge',
    permission: 'workspace',
    share: 'not-shared',
    params: GitAbortOperation,
    handler: async (params, { runtime }) =>
      runtime.abortRuntimeGitMerge(params.worktree, {
        expectedRunIdentity: params.expectedRunIdentity
      })
  }),
  defineGitUserActMethod({
    name: 'git.completeMerge',
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeSelector,
    handler: async (params, { runtime }) => runtime.completeRuntimeGitMerge(params.worktree)
  }),
  defineGitUserActMethod({
    name: 'git.abortRebase',
    permission: 'workspace',
    share: 'not-shared',
    params: GitAbortOperation,
    handler: async (params, { runtime }) =>
      runtime.abortRuntimeGitRebase(params.worktree, {
        expectedRunIdentity: params.expectedRunIdentity
      })
  }),
  defineMethod({
    name: 'git.continueRebase',
    permission: 'workspace',
    share: 'not-shared',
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
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeSelector,
    handler: async (params, { runtime }) => runtime.readRuntimeGitRebaseAutoStash(params.worktree)
  }),
  ...GIT_COMMIT_ACTION_METHODS,
  defineGitUserActMethod({
    name: 'git.checkout',
    permission: 'workspace',
    share: 'not-shared',
    params: GitCheckout,
    handler: async (params, { runtime }) =>
      runtime.checkoutRuntimeGitBranch(params.worktree, params.branch, params.detached)
  }),
  defineMethod({
    name: 'git.localBranches',
    permission: 'workspace',
    share: 'not-shared',
    params: GitLocalBranches,
    handler: async (params, { runtime }) =>
      runtime.listRuntimeGitLocalBranches(params.worktree, params.wakeWslDistro === true)
  }),
  ...GIT_BRANCH_METHODS,
  ...GIT_DIFF_METHODS,
  defineMethod({
    name: 'git.branchCompare',
    permission: 'workspace',
    share: 'not-shared',
    params: GitBranchCompare,
    handler: async (params, { runtime }) =>
      runtime.getRuntimeGitBranchCompare(params.worktree, params.baseRef, params.admissionTier)
  }),
  defineMethod({
    name: 'git.commitCompare',
    permission: 'workspace',
    share: 'not-shared',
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
    permission: 'workspace',
    share: 'not-shared',
    params: GitTargetedRemote,
    handler: async (params, { runtime }) =>
      runtime.fetchRuntimeGit(params.worktree, params.pushTarget, params.forSync)
  }),
  // Not a user act: safe-auto fork sync sends this on every catalog load.
  defineMethod({
    name: 'git.forkSync',
    permission: 'workspace',
    share: 'not-shared',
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
    permission: 'workspace',
    share: 'not-shared',
    params: GitTargetedRemote,
    handler: async (params, { runtime }) =>
      runtime.pullRuntimeGit(params.worktree, params.pushTarget, params.afterFetch)
  }),
  defineGitUserActMethod({
    name: 'git.fastForward',
    permission: 'workspace',
    share: 'not-shared',
    params: GitTargetedRemote,
    handler: async (params, { runtime }) =>
      params.pushTarget === undefined
        ? runtime.fastForwardRuntimeGit(params.worktree)
        : runtime.fastForwardRuntimeGit(params.worktree, params.pushTarget)
  }),
  defineGitUserActMethod({
    name: 'git.rebaseFromBase',
    permission: 'workspace',
    share: 'not-shared',
    params: GitRebaseFromBase,
    handler: async (params, { runtime }) =>
      runtime.rebaseRuntimeGitFromBase(params.worktree, params.baseRef)
  }),
  defineGitUserActMethod({
    name: 'git.push',
    permission: 'workspace',
    share: 'not-shared',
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
    permission: 'workspace',
    share: 'not-shared',
    params: GitCommit,
    handler: (params, context) =>
      rememberClientWrite('git.commit', params.clientWriteId, context, () =>
        context.runtime.commitRuntimeGit(params.worktree, params.message, params.repoPath)
      )
  }),
  ...GIT_COMMIT_MESSAGE_GENERATION_METHODS,
  defineGitUserActMethod({
    name: 'git.stage',
    permission: 'workspace',
    share: 'not-shared',
    params: GitFilePath,
    handler: async (params, { runtime }) =>
      runtime.stageRuntimeGitPath(params.worktree, params.filePath)
  }),
  defineGitUserActMethod({
    name: 'git.bulkStage',
    permission: 'workspace',
    share: 'not-shared',
    params: GitBulkStage,
    handler: async ({ worktree, filePaths, scope, repoPath }, { runtime }) =>
      runtime.bulkStageRuntimeGitPaths(worktree, filePaths, scope, repoPath)
  }),
  defineGitUserActMethod({
    name: 'git.resolveConflict',
    permission: 'workspace',
    share: 'not-shared',
    params: GitResolveConflict,
    handler: async (params, { runtime }) =>
      runtime.resolveRuntimeGitConflict(params.worktree, params.filePath, params.resolution)
  }),
  defineGitUserActMethod({
    name: 'git.unstage',
    permission: 'workspace',
    share: 'not-shared',
    params: GitFilePath,
    handler: async (params, { runtime }) =>
      runtime.unstageRuntimeGitPath(params.worktree, params.filePath)
  }),
  defineGitUserActMethod({
    name: 'git.bulkUnstage',
    permission: 'workspace',
    share: 'not-shared',
    params: GitBulkPaths,
    handler: async ({ worktree, filePaths, repoPath }, { runtime }) =>
      runtime.bulkUnstageRuntimeGitPaths(worktree, filePaths, repoPath)
  }),
  defineGitUserActMethod({
    name: 'git.discard',
    permission: 'workspace',
    share: 'not-shared',
    params: GitFilePath,
    handler: async (params, { runtime }) =>
      runtime.discardRuntimeGitPath(params.worktree, params.filePath)
  }),
  defineGitUserActMethod({
    name: 'git.bulkDiscard',
    permission: 'workspace',
    share: 'not-shared',
    params: GitBulkDiscard,
    handler: async ({ worktree, filePaths, stagedPaths, repoPath }, { runtime }) =>
      runtime.bulkDiscardRuntimeGitPaths(worktree, filePaths, stagedPaths, repoPath)
  }),
  ...GIT_REMOTE_METHODS,
  ...GIT_REMOTE_URL_METHODS
]
