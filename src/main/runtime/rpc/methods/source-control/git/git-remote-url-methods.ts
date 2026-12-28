import { defineMethod } from '../../../core'
import {
  GitRemoteCommitUrl,
  GitRemoteFileUrl
} from '../../../../../../shared/rpc-contract/source-control/git-params'

export const GIT_REMOTE_URL_METHODS = [
  defineMethod({
    name: 'git.remoteFileUrl',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitRemoteFileUrl,
    handler: async ({ worktree, relativePath, line, endLine, wakeWslDistro }, { runtime }) =>
      runtime.getRuntimeGitRemoteFileUrl(
        worktree,
        relativePath,
        line,
        endLine,
        wakeWslDistro === true
      )
  }),
  defineMethod({
    name: 'git.remoteCommitUrl',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitRemoteCommitUrl,
    handler: async (params, { runtime }) =>
      runtime.getRuntimeGitRemoteCommitUrl(
        params.worktree,
        params.sha,
        params.wakeWslDistro === true
      )
  })
]
