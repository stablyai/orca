import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'

const RESOLVED_STAGE_RECORD = /[0-7]{6} [0-9a-f]{40,64} ([1-3])\t([^\0]+)\0/g
const OUR_STAGE = '2'

/** Git's own words when `rebase --continue` refuses unstaged changes. */
export const UNSTAGED_CONFLICT_RESOLUTIONS =
  'You must edit all merge conflicts and then mark them as resolved using git add'

/** Whether a conflict's file changed after it was staged as resolved, or was unstaged again: Git would commit the older text. */
export async function hasUnstagedConflictResolutions(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  const execution = {
    ...gitOptionsForWorktree(worktreePath, options),
    // An output cap would block Continue in a worktree with very many changed files.
    maxBuffer: Number.MAX_SAFE_INTEGER
  }
  const listsResolvedPath = async (args: string[], resolvedPaths: ReadonlySet<string>) => {
    const { stdout } = await gitExecFileAsync(args, execution)
    return stdout.split('\0').some((path) => resolvedPaths.has(path))
  }
  // Git remembers a resolved path until the next operation, also once it is unstaged.
  const { stdout: resolved } = await gitExecFileAsync(
    ['ls-files', '--resolve-undo', '--full-name', '-z', '--', ':/'],
    execution
  )
  const resolvedPaths = new Set<string>()
  const ourPaths = new Set<string>()
  for (const [, stage, path] of resolved.matchAll(RESOLVED_STAGE_RECORD)) {
    resolvedPaths.add(path)
    if (stage === OUR_STAGE) {
      ourPaths.add(path)
    }
  }
  if (resolvedPaths.size === 0) {
    return false
  }
  if (
    await listsResolvedPath(
      [
        '-c',
        'diff.relative=false',
        'diff',
        '--no-ext-diff',
        '--no-renames',
        '--ignore-submodules=dirty',
        '--name-only',
        '-z'
      ],
      resolvedPaths
    )
  ) {
    return true
  }
  // Unstaging a kept file that our side had deleted leaves it untracked, which diff omits.
  const pathsWeDeleted = resolvedPaths.difference(ourPaths)
  return (
    pathsWeDeleted.size > 0 &&
    listsResolvedPath(
      ['ls-files', '--others', '--exclude-standard', '--full-name', '-z', '--', ':/'],
      pathsWeDeleted
    )
  )
}
