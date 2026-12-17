import type { GitCommitActionResult } from '../../../../../shared/git/commands/git-commit-action'
import type { PreloadApi } from '../../../../../preload/api-types'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import { resolveRuntimeWorktreeByPath } from '../workspaces/web-runtime-worktree-catalog'
import { callGitWriteRpc } from './web-git-write-rpc'

export function createGitCommitActionsApi(): Pick<
  PreloadApi['git'],
  'createBranch' | 'cherryPick' | 'revert' | 'sequencerAbort' | 'sequencerContinue'
> {
  return {
    createBranch: async ({ worktreePath, name, startPoint }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      return callRuntimeResult('git.createBranch', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        name,
        startPoint
      })
    },
    sequencerContinue: async ({ worktreePath, operation }) => {
      const result = await callGitWriteRpc<GitCommitActionResult | { ok: boolean }>(
        'git.sequencerContinue',
        worktreePath,
        { operation }
      )
      return typeof result === 'object' && result !== null && 'outcome' in result
        ? result
        : undefined
    },
    sequencerAbort: async ({ worktreePath, operation }) => {
      const worktree = await resolveRuntimeWorktreeByPath(worktreePath)
      await callRuntimeResult('git.sequencerAbort', {
        worktree: toRuntimeWorktreeSelector(worktree.id),
        operation
      })
    },
    cherryPick: ({ worktreePath, commitId }) =>
      callGitWriteRpc('git.cherryPick', worktreePath, { commitId }),
    revert: ({ worktreePath, commitId }) =>
      callGitWriteRpc('git.revert', worktreePath, { commitId })
  }
}
