import * as path from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { parentDirectoriesOf } from '../submodules/submodule-paths'
import { readGitCommandFailureStderr } from '#shared/git/commands/git-command-failure-text'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { bulkPathspecCommands, gitReportedPath } from '../git-pathspec'

/** Drop paths neither on disk nor tracked; rethrows `error` unless a vanished path explains it. */
export async function withoutVanishedPaths(
  worktreePath: string,
  filePaths: string[],
  error: unknown,
  options: GitRuntimeOptions
): Promise<string[]> {
  const hostRoot = resolveWorktreeHostPath(worktreePath, options)
  if (
    !hostRoot ||
    !/pathspec '.*' did not match any file/s.test(readGitCommandFailureStderr(error) ?? '')
  ) {
    throw error
  }
  const presence = await mapWithConcurrency(filePaths, 8, (filePath) =>
    lstatIfPresent(path.join(hostRoot, filePath)).then(
      (stats) => stats !== undefined,
      () => true
    )
  )
  const absent = filePaths.filter((_, index) => !presence[index])
  // A tracked file missing from disk is a deletion to stage.
  const tracked = new Set<string>()
  for (const args of bulkPathspecCommands(
    ['ls-files', '-z', '--cached', '--'],
    absent,
    worktreePath,
    options
  )) {
    const { stdout } = await gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
    const paths = stdout.split('\0')
    // A deleted directory pathspec still matches its tracked descendants.
    for (const trackedPath of parentDirectoriesOf(paths)) {
      tracked.add(trackedPath)
    }
    for (const trackedPath of paths) {
      tracked.add(trackedPath)
    }
  }
  const vanished = new Set(
    absent.filter((filePath) => !tracked.has(gitReportedPath(filePath, worktreePath, options)))
  )
  if (vanished.size === 0) {
    throw error
  }
  return filePaths.filter((filePath) => !vanished.has(filePath))
}
