import { defineMethod } from '../../../core'
import {
  GitRemoteCommitUrl,
  GitRemoteFileUrl,
  GitRemotes
} from '../../../../../../shared/rpc-contract/source-control/git-params'

// Remote reads stay in their own module so the main git method table keeps its line budget.
export const GIT_REMOTE_METHODS = [
  defineMethod({
    name: 'git.remotes',
    permission: 'workspace',
    share: 'not-shared',
    params: GitRemotes,
    handler: async (params, { runtime }) =>
      runtime.getRuntimeGitRemotes(params.worktree, params.repoPath)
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
