import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'

/**
 * Why a merge, cherry-pick or revert can't be continued yet: a conflict's file changed after it was staged
 * as resolved, or was unstaged again. Git would commit the older text without a word.
 */
export async function unstagedConflictResolutionsText(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<string | null> {
  const execution = gitOptionsForWorktree(worktreePath, options)
  // Git remembers a resolved path until the next operation, also once it is unstaged.
  const { stdout: resolved } = await gitExecFileAsync(
    ['ls-files', '--resolve-undo', '--full-name', '-z'],
    execution
  )
  const resolvedPaths = new Set(
    resolved.split('\0').map((record) => record.slice(record.indexOf('\t') + 1))
  )
  resolvedPaths.delete('')
  if (resolvedPaths.size === 0) {
    return null
  }
  const { stdout: changed } = await gitExecFileAsync(
    ['diff', '--no-ext-diff', '--ignore-submodules=dirty', '--name-only', '-z'],
    // An output cap would block the merge in a worktree with very many changed files.
    { ...execution, maxBuffer: Number.MAX_SAFE_INTEGER }
  )
  const unstaged = changed.split('\0').filter((path) => resolvedPaths.has(path))
  if (unstaged.length === 0) {
    return null
  }
  const listed = unstaged.slice(0, 3).join(', ') + (unstaged.length > 3 ? ', …' : '')
  return `${listed} changed after the conflict was resolved. Stage ${unstaged.length > 1 ? 'them' : 'it'}, then continue.`
}
