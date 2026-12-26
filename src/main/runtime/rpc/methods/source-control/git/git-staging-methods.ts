import {
  GitBulkDiscard,
  GitBulkPaths,
  GitBulkStage,
  GitFilePath,
  GitResolveConflict,
  GitWorkingTreeCarry
} from '#shared/rpc-contract/source-control/git-params'
import { defineGitUserActMethod } from './git-user-act-method'

export const GIT_STAGING_METHODS = [
  defineGitUserActMethod({
    name: 'git.carryWorkingTreeChanges',
    permission: 'workspace',
    share: 'not-shared',
    params: GitWorkingTreeCarry,
    handler: async (params, { runtime }) =>
      runtime.carryRuntimeWorkingTreeChanges(params.sourceWorktree, params.worktree, {
        clientMutationId: params.clientMutationId,
        targetInstanceId: params.worktreeInstanceId,
        replayOnly: params.clientMutationReplayOnly
      })
  }),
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
    handler: async (params, { runtime }) =>
      runtime.bulkStageRuntimeGitPaths(params.worktree, params.filePaths, params.scope)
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
    handler: async (params, { runtime }) =>
      runtime.bulkUnstageRuntimeGitPaths(params.worktree, params.filePaths)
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
    handler: async (params, { runtime }) =>
      runtime.bulkDiscardRuntimeGitPaths(params.worktree, params.filePaths, params.stagedPaths)
  })
]
