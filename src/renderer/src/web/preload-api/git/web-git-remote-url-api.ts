import type { PreloadApi } from '../../../../../preload/api-types'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { resolveRuntimeWorktreeByPath } from '../workspaces/web-runtime-worktree-catalog'

type WebGitRemoteUrlApi = Pick<
  PreloadApi['git'],
  'remoteFileUrl' | 'remoteCommitUrl' | 'remoteRepoLink'
>

export function createWebGitRemoteUrlApi(): WebGitRemoteUrlApi {
  return {
    remoteFileUrl: async ({ worktreePath, relativePath, line, endLine }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.remoteFileUrl', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        relativePath,
        line,
        endLine
      })
    },
    remoteCommitUrl: async ({ worktreePath, sha }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.remoteCommitUrl', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        sha
      })
    },
    remoteRepoLink: async ({ worktreePath }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.remoteRepoLink', {
        worktree: toRuntimeWorktreeSelector(worktree.id)
      })
    }
  }
}
