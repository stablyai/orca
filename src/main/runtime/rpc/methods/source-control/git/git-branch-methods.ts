import { GitSwitchBranch } from '../../../../../../shared/rpc-contract/source-control/git-params'
import { defineGitUserActMethod } from './git-user-act-method'

export const GIT_BRANCH_METHODS = [
  defineGitUserActMethod({
    name: 'git.switchBranch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitSwitchBranch,
    handler: async (params, { runtime }) =>
      runtime.switchRuntimeGitBranch(params.worktree, params.target)
  })
]
