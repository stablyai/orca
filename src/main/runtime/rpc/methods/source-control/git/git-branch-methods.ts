import { defineMethod } from '../../../core'
import {
  GitDeleteUpstreamBranch,
  GitSwitchBranch
} from '../../../../../../shared/rpc-contract/source-control/git-params'

export const GIT_BRANCH_METHODS = [
  defineMethod({
    name: 'git.switchBranch',
    permission: 'workspace',
    share: 'not-shared',
    params: GitSwitchBranch,
    handler: async (params, { runtime }) =>
      runtime.switchRuntimeGitBranch(params.worktree, params.target)
  }),
  defineMethod({
    name: 'git.deleteUpstreamBranch',
    permission: 'workspace',
    share: 'not-shared',
    params: GitDeleteUpstreamBranch,
    handler: async (params, { runtime }) =>
      runtime.deleteRuntimeGitUpstreamBranch(params.worktree, {
        localBranch: params.localBranch,
        upstreamName: params.upstreamName,
        reviewHeadSha: params.reviewHeadSha,
        baseBranch: params.baseBranch
      })
  })
]
