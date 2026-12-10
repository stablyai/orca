import { defineMethod } from '../../../core'
import {
  GitBulkPaths,
  GitBulkStage,
  GitFilePath,
  GitResolveConflict,
  GitWorkingTreeCarry
} from '../../../../../../shared/rpc-contract/source-control/git-params'

export const GIT_STAGING_METHODS = [
  defineMethod({
    name: 'git.carryWorkingTreeChanges',
    permission: 'workspace',
    share: 'not-shared',
    params: GitWorkingTreeCarry,
    handler: async (params, { runtime }) =>
      runtime.carryRuntimeWorkingTreeChanges(params.sourceWorktree, params.worktree)
  }),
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
  })
]
