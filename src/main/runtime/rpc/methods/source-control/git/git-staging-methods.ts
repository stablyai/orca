import {
  GitBulkDiscard,
  GitBulkPaths,
  GitBulkStage,
  GitFilePath,
  GitResolveConflict,
  GitWorkingTreeCarry
} from '#shared/rpc-contract/source-control/git-params'
import { notShared } from '../../../core'
import { defineGitUserActMethod } from './git-user-act-method'

export const GIT_STAGING_METHODS = [
  defineGitUserActMethod({
    name: 'git.carryWorkingTreeChanges',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    handler: async (params, { runtime }) =>
      runtime.bulkStageRuntimeGitPaths(params.worktree, params.filePaths, params.scope)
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
    handler: async (params, { runtime }) =>
      runtime.bulkUnstageRuntimeGitPaths(params.worktree, params.filePaths)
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
    handler: async (params, { runtime }) =>
      runtime.bulkDiscardRuntimeGitPaths(params.worktree, params.filePaths, params.stagedPaths)
  })
]
