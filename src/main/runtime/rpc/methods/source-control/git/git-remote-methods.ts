import { defineMethod } from '../../../core'
import { GitRemotes } from '#shared/rpc-contract/source-control/git-params'

// Remote reads stay in their own module so the main git method table keeps its line budget.
export const GIT_REMOTE_METHODS = [
  defineMethod({
    name: 'git.remotes',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitRemotes,
    handler: async (params, { runtime }) =>
      runtime.getRuntimeGitRemotes(params.worktree, params.repoPath)
  })
]
