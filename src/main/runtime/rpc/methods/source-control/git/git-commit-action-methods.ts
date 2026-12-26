import {
  GitCommitAction,
  GitSequencer,
  GitCreateBranch
} from '../../../../../../shared/rpc-contract/source-control/git-params'
import { defineGitUserActMethod } from './git-user-act-method'

export const GIT_COMMIT_ACTION_METHODS = [
  defineGitUserActMethod({
    name: 'git.createBranch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitCreateBranch,
    handler: async (params, { runtime }) =>
      runtime.createRuntimeGitBranch(params.worktree, params.name, params.startPoint)
  }),
  defineGitUserActMethod({
    name: 'git.sequencerContinue',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitSequencer,
    handler: async (params, { runtime }) =>
      runtime.sequencerContinueRuntimeGit(params.worktree, params.operation)
  }),
  defineGitUserActMethod({
    name: 'git.sequencerAbort',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitSequencer,
    handler: async (params, { runtime }) =>
      runtime.sequencerAbortRuntimeGit(params.worktree, params.operation, {
        expectedRunIdentity: params.expectedRunIdentity
      })
  }),
  defineGitUserActMethod({
    name: 'git.cherryPick',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitCommitAction,
    handler: async (params, { runtime }) =>
      runtime.cherryPickRuntimeGit(params.worktree, params.commitId)
  }),
  defineGitUserActMethod({
    name: 'git.revert',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitCommitAction,
    handler: async (params, { runtime }) =>
      runtime.revertRuntimeGit(params.worktree, params.commitId)
  })
]
