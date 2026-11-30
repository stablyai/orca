import { GIT_STATUS_METHODS } from './git-status-methods'
import { GIT_COMMIT_ACTION_METHODS } from './git-commit-action-methods'
import { defineMethod } from '../../../core'
import { GIT_LOCAL_BASE_BRANCH_SYNC_METHODS } from './git-local-base-branch-sync-methods'
import { GIT_COMMIT_MESSAGE_GENERATION_METHODS } from './git-commit-message-generation-methods'
import { GIT_BRANCH_METHODS } from './git-branch-methods'
import { GIT_DIFF_METHODS } from './git-diff-methods'
import {
  GitAbortOperation,
  GitBranchCompare,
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
  GitRefs,
  GitRemotes,
  GitPush,
  GitRebaseFromBase,
  GitRemoteCommitUrl,
  GitRemoteFileUrl,
  GitTargetedRemote,
  WorktreeSelector
} from '../../../../../../shared/rpc-contract/source-control/git-params'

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
    name: 'git.remotes',
    permission: 'workspace',
    params: GitRemotes,
    handler: async (params, { runtime }) =>
      runtime.getRuntimeGitRemotes(params.worktree, params.repoPath)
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
  defineMethod({
    name: 'git.abortMerge',
    permission: 'workspace',
    share: 'not-shared',
    params: GitAbortOperation,
    handler: async (params, { runtime }) =>
      runtime.abortRuntimeGitMerge(params.worktree, {
        expectedRunIdentity: params.expectedRunIdentity
      })
  }),
  defineMethod({
    name: 'git.completeMerge',
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeSelector,
    handler: async (params, { runtime }) => runtime.completeRuntimeGitMerge(params.worktree)
  }),
  defineMethod({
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
    handler: async (params, { runtime }) =>
      runtime.continueRuntimeGitRebase(params.worktree, params.action, {
        expected: params.expected
      })
  }),
  defineMethod({
    name: 'git.rebaseAutoStash',
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeSelector,
    handler: async (params, { runtime }) => runtime.readRuntimeGitRebaseAutoStash(params.worktree)
  }),
  ...GIT_COMMIT_ACTION_METHODS,
  defineMethod({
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
    params: WorktreeSelector,
    handler: async (params, { runtime }) => runtime.listRuntimeGitLocalBranches(params.worktree)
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
      runtime.getRuntimeGitCommitCompare(params.worktree, params.commitId, params.repoPath)
  }),
  defineMethod({
    name: 'git.upstreamStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: GitTargetedRemote,
    handler: async (params, { runtime }) =>
      params.pushTarget === undefined
        ? runtime.getRuntimeGitUpstreamStatus(params.worktree)
        : runtime.getRuntimeGitUpstreamStatus(params.worktree, params.pushTarget)
  }),
  defineMethod({
    name: 'git.fetch',
    permission: 'workspace',
    share: 'not-shared',
    params: GitTargetedRemote,
    handler: async (params, { runtime }) =>
      params.pushTarget === undefined
        ? runtime.fetchRuntimeGit(params.worktree)
        : runtime.fetchRuntimeGit(params.worktree, params.pushTarget)
  }),
  defineMethod({
    name: 'git.forkSync',
    permission: 'workspace',
    share: 'not-shared',
    params: GitForkSync,
    handler: async (params, { runtime }) =>
      runtime.syncRuntimeGitForkDefaultBranch(params.worktree, params.expectedUpstream)
  }),
  defineMethod({
    name: 'git.pull',
    permission: 'workspace',
    share: 'not-shared',
    params: GitTargetedRemote,
    handler: async (params, { runtime }) =>
      params.pushTarget === undefined
        ? runtime.pullRuntimeGit(params.worktree)
        : runtime.pullRuntimeGit(params.worktree, params.pushTarget)
  }),
  defineMethod({
    name: 'git.fastForward',
    permission: 'workspace',
    share: 'not-shared',
    params: GitTargetedRemote,
    handler: async (params, { runtime }) =>
      params.pushTarget === undefined
        ? runtime.fastForwardRuntimeGit(params.worktree)
        : runtime.fastForwardRuntimeGit(params.worktree, params.pushTarget)
  }),
  defineMethod({
    name: 'git.rebaseFromBase',
    permission: 'workspace',
    share: 'not-shared',
    params: GitRebaseFromBase,
    handler: async (params, { runtime }) =>
      runtime.rebaseRuntimeGitFromBase(params.worktree, params.baseRef)
  }),
  defineMethod({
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
  defineMethod({
    name: 'git.commit',
    permission: 'workspace',
    share: 'not-shared',
    params: GitCommit,
    handler: async (params, { runtime }) =>
      runtime.commitRuntimeGit(params.worktree, params.message)
  }),
  ...GIT_COMMIT_MESSAGE_GENERATION_METHODS,
  defineMethod({
    name: 'git.stage',
    permission: 'workspace',
    share: 'not-shared',
    params: GitFilePath,
    handler: async (params, { runtime }) =>
      runtime.stageRuntimeGitPath(params.worktree, params.filePath)
  }),
  defineMethod({
    name: 'git.bulkStage',
    permission: 'workspace',
    share: 'not-shared',
    params: GitBulkStage,
    handler: async (params, { runtime }) =>
      runtime.bulkStageRuntimeGitPaths(params.worktree, params.filePaths, params.scope)
  }),
  defineMethod({
    name: 'git.resolveConflict',
    permission: 'workspace',
    share: 'not-shared',
    params: GitResolveConflict,
    handler: async (params, { runtime }) =>
      runtime.resolveRuntimeGitConflict(params.worktree, params.filePath, params.resolution)
  }),
  defineMethod({
    name: 'git.unstage',
    permission: 'workspace',
    share: 'not-shared',
    params: GitFilePath,
    handler: async (params, { runtime }) =>
      runtime.unstageRuntimeGitPath(params.worktree, params.filePath)
  }),
  defineMethod({
    name: 'git.bulkUnstage',
    permission: 'workspace',
    share: 'not-shared',
    params: GitBulkPaths,
    handler: async (params, { runtime }) =>
      runtime.bulkUnstageRuntimeGitPaths(params.worktree, params.filePaths)
  }),
  defineMethod({
    name: 'git.discard',
    permission: 'workspace',
    share: 'not-shared',
    params: GitFilePath,
    handler: async (params, { runtime }) =>
      runtime.discardRuntimeGitPath(params.worktree, params.filePath)
  }),
  defineMethod({
    name: 'git.bulkDiscard',
    permission: 'workspace',
    share: 'not-shared',
    params: GitBulkPaths,
    handler: async (params, { runtime }) =>
      runtime.bulkDiscardRuntimeGitPaths(params.worktree, params.filePaths)
  }),
  defineMethod({
    name: 'git.remoteFileUrl',
    permission: 'workspace',
    share: 'not-shared',
    params: GitRemoteFileUrl,
    handler: async ({ worktree, relativePath, line, endLine }, { runtime }) =>
      runtime.getRuntimeGitRemoteFileUrl(worktree, relativePath, line, endLine)
  }),
  defineMethod({
    name: 'git.remoteCommitUrl',
    permission: 'workspace',
    share: 'not-shared',
    params: GitRemoteCommitUrl,
    handler: async (params, { runtime }) =>
      runtime.getRuntimeGitRemoteCommitUrl(params.worktree, params.sha)
  })
]
