import { lstat } from 'node:fs/promises'
import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { readGitCommandFailureStderr } from '#shared/git/commands/git-command-failure-text'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { bulkPathspecCommands, gitReportedPath } from '../git-pathspec'
import { hasAncestorInSet, parentDirectoriesOf } from '../submodules/submodule-paths'
import { ignoreAbsence, worktreeHostPaths } from './tracked-restore-guard'

export function isBeyondSymlinkRefusal(error: unknown): boolean {
  return /pathspec '.*' is beyond a symbolic link/s.test(readGitCommandFailureStderr(error) ?? '')
}

/** The paths under a folder that a link replaced; Git lists them as deleted but `add` refuses them. Rethrows `error` when there are none. */
export async function pathsBehindLinkedFolders(
  worktreePath: string,
  filePaths: readonly string[],
  error: unknown,
  options: GitRuntimeOptions
): Promise<Set<string>> {
  const behind = await findPathsBehindLinkedFolders(worktreePath, filePaths, options)
  if (behind.size === 0) {
    throw error
  }
  return behind
}

/** Asks the disk, not Git: Git for Windows takes a junction for a plain folder. */
export async function findPathsBehindLinkedFolders(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions
): Promise<Set<string>> {
  const { toHostPath } = worktreeHostPaths(worktreePath, options)
  const gitPaths = filePaths.map((filePath) => gitReportedPath(filePath, worktreePath, options))
  const linkedFolders = new Set<string>()
  await forEachWithConcurrency([...parentDirectoriesOf(gitPaths)], 8, async (folder) => {
    const stats = await lstat(toHostPath(folder)).catch(ignoreAbsence)
    if (stats && !stats.isDirectory()) {
      linkedFolders.add(folder)
    }
  })
  return new Set(filePaths.filter((_, index) => hasAncestorInSet(gitPaths[index], linkedFolders)))
}

/** Records the deletions as `git add --all` would; `--cached` leaves the link's target alone. */
export async function stageDeletionsBehindLinks(
  worktreePath: string,
  filePaths: Iterable<string>,
  options: GitRuntimeOptions
): Promise<void> {
  for (const args of bulkPathspecCommands(
    ['rm', '--cached', '--force', '-r', '--quiet', '--ignore-unmatch', '--'],
    [...filePaths],
    worktreePath,
    options
  )) {
    await gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
  }
}
