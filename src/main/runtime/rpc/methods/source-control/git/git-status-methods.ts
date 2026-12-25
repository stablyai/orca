import { GIT_REVERT_CONFLICT_CLIENT_CAPABILITY } from '../../../../../../shared/git/commands/git-commit-action'
import type { GitConflictOperation } from '../../../../../../shared/git/status/git-status-types'
import {
  GitStatusParams,
  GitSubmoduleStatus,
  GitUpstreamStatusParams,
  WorktreeSelector
} from '../../../../../../shared/rpc-contract/source-control/git-params'
import { defineMethod } from '../../../core'
import { GIT_TASK_FOLDER_METHODS } from './git-task-folder-methods'

function projectConflictOperation(
  operation: GitConflictOperation,
  capabilities?: readonly string[]
): GitConflictOperation {
  return operation === 'revert' && !capabilities?.includes(GIT_REVERT_CONFLICT_CLIENT_CAPABILITY)
    ? 'unknown'
    : operation
}

export const GIT_STATUS_METHODS = [
  defineMethod({
    name: 'git.submoduleStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: GitSubmoduleStatus,
    handler: async (params, { runtime, clientCapabilities }) => {
      const status = await runtime.getRuntimeGitSubmoduleStatus(
        params.worktree,
        params.submodulePath,
        params.area
      )
      return {
        ...status,
        conflictOperation: projectConflictOperation(status.conflictOperation, clientCapabilities)
      }
    }
  }),
  defineMethod({
    name: 'git.status',
    permission: 'workspace',
    share: 'not-shared',
    params: GitStatusParams,
    handler: async (params, { runtime, signal, clientCapabilities, clientKind }) => {
      const origin = params.origin ?? (clientKind === 'mobile' ? 'mobile' : undefined)
      const options =
        origin === undefined &&
        params.includeIgnored === undefined &&
        params.includeLineStats === undefined &&
        params.includeUpstreamStatus === undefined &&
        params.bypassEffectiveUpstreamNegativeCache === undefined &&
        params.reuseLineStats === undefined &&
        params.branchLineTotalMergeBase === undefined &&
        params.admissionTier === undefined &&
        params.wakeWslDistro !== true &&
        signal === undefined
          ? undefined
          : {
              ...(origin === undefined ? {} : { origin }),
              ...(params.includeIgnored === undefined
                ? {}
                : { includeIgnored: params.includeIgnored }),
              ...(params.includeLineStats === undefined
                ? {}
                : { includeLineStats: params.includeLineStats }),
              ...(params.includeUpstreamStatus === undefined
                ? {}
                : { includeUpstreamStatus: params.includeUpstreamStatus }),
              ...(params.bypassEffectiveUpstreamNegativeCache === true
                ? { bypassEffectiveUpstreamNegativeCache: true }
                : {}),
              ...(params.reuseLineStats === true ? { reuseLineStats: true } : {}),
              ...(params.branchLineTotalMergeBase === undefined
                ? {}
                : { branchLineTotalMergeBase: params.branchLineTotalMergeBase }),
              admissionTier: params.admissionTier ?? 'status',
              ...(params.wakeWslDistro === true ? { wakeWslDistro: true } : {}),
              ...(signal ? { signal } : {})
            }
      const status = await (options === undefined
        ? runtime.getRuntimeGitStatus(params.worktree, { admissionTier: 'status' })
        : runtime.getRuntimeGitStatus(params.worktree, options))
      return {
        ...status,
        conflictOperation: projectConflictOperation(status.conflictOperation, clientCapabilities)
      }
    }
  }),
  defineMethod({
    name: 'git.atRiskLocalFiles',
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeSelector,
    handler: async (params, { runtime, signal }) =>
      runtime.readRuntimeWorktreeAtRiskLocalFiles(params.worktree, signal)
  }),
  defineMethod({
    name: 'git.conflictOperation',
    permission: 'workspace',
    share: 'not-shared',
    params: WorktreeSelector,
    handler: async (params, { runtime, clientCapabilities }) =>
      projectConflictOperation(
        await runtime.getRuntimeGitConflictOperation(params.worktree),
        clientCapabilities
      )
  }),
  defineMethod({
    name: 'git.upstreamStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: GitUpstreamStatusParams,
    handler: async (params, { runtime }) =>
      runtime.getRuntimeGitUpstreamStatus(
        params.worktree,
        params.pushTarget,
        params.divergedProbeMode ? { divergedProbeMode: params.divergedProbeMode } : undefined
      )
  }),
  ...GIT_TASK_FOLDER_METHODS
]
