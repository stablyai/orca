import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { bulkPathspecCommands, gitReportedPath } from '../git-pathspec'

/** The requested paths that Git reports as added (intent-to-add only) or deleted in the worktree. */
export async function listWorktreeDiffPaths(
  worktreePath: string,
  filePaths: readonly string[],
  diffFilter: 'A' | 'D',
  options: GitRuntimeOptions
): Promise<Set<string>> {
  // For the whole-worktree fallback: --no-renames stops Git pairing a moved tracked file with its
  // intent-to-add copy as R, and --ignore-submodules=dirty stops it running status in each submodule.
  const diffArgs = [
    'diff',
    '--no-renames',
    '--ignore-submodules=dirty',
    '--name-only',
    '--relative',
    '-z',
    `--diff-filter=${diffFilter}`,
    '--'
  ]
  const commands = bulkPathspecCommands(diffArgs, filePaths, worktreePath, options)
  // Keep one subprocess per call: past one argv chunk, diff the whole worktree instead.
  const { stdout } = await gitExecFileAsync(
    commands.length === 1 ? commands[0] : diffArgs,
    gitOptionsForWorktree(worktreePath, options)
  )
  const reported = new Set(stdout.split('\0'))
  return new Set(
    filePaths.filter((filePath) => reported.has(gitReportedPath(filePath, worktreePath, options)))
  )
}
