import { lstat } from '../../../filesystem/asar-transparent-fs'
import { forEachWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { encodeGitPathspecs } from '../../../../shared/git/paths/git-pathspec-stdin'
import {
  type GitUnstagedRename,
  type GitWorktreeChange,
  worktreeChangePath
} from '../../../../shared/git/paths/git-worktree-change'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { bulkPathspecCommands, gitReportedPath, literalPathspec } from '../git-pathspec'
import { getRepoRelativePrefix, selectedRenameSources } from './selected-unstaged-renames'
import { ignoreAbsence, worktreeHostPaths } from './tracked-restore-guard'

async function checkRenamePaths(
  worktreePath: string,
  renames: readonly GitUnstagedRename[],
  sources: readonly string[],
  options: GitRuntimeOptions
): Promise<boolean> {
  const { toHostPath } = worktreeHostPaths(worktreePath, options)
  await forEachWithConcurrency(renames, 16, async ({ path }) => {
    const file = await lstat(toHostPath(gitReportedPath(path, worktreePath, options))).catch(
      ignoreAbsence
    )
    if (!file || (!file.isFile() && !file.isSymbolicLink())) {
      throw new Error('The renamed file changed. Refresh Source Control before staging.')
    }
  })
  await forEachWithConcurrency(sources, 16, async (source) => {
    if (await lstat(toHostPath(source)).catch(ignoreAbsence)) {
      throw new Error('The original path is back. Refresh Source Control before staging.')
    }
  })
  return true
}

export async function stageSelectedChanges(
  worktreePath: string,
  changes: GitWorktreeChange[],
  options: GitRuntimeOptions
): Promise<string[]> {
  const renames = changes.filter((change) => typeof change !== 'string')
  const paths = changes.filter((change) => typeof change === 'string')
  const gitOptions = gitOptionsForWorktree(worktreePath, options)
  const sources = renames.length
    ? await selectedRenameSources(
        worktreePath,
        changes.map(worktreeChangePath),
        await getRepoRelativePrefix(worktreePath, options),
        options,
        renames,
        'stage'
      )
    : []
  if (paths.length) {
    await gitExecFileAsync(['add', '--pathspec-from-file=-', '--pathspec-file-nul'], {
      ...gitOptions,
      stdin: encodeGitPathspecs(paths.map((path) => literalPathspec(path, worktreePath, options))),
      beforeStart: renames.length
        ? () => checkRenamePaths(worktreePath, renames, sources, options)
        : undefined
    })
  }
  if (!renames.length) {
    return paths
  }

  // An add pathspec would also stage a replacement file or an entire directory at the old name.
  const pending = new Set(sources)
  const destinations = new Map(
    renames.map((move) => [`./${gitReportedPath(move.path, worktreePath, options)}`, move])
  )
  const update = ['update-index', '-z']
  for (const args of bulkPathspecCommands(
    update,
    [...destinations.keys()],
    worktreePath,
    options,
    (path) => path
  )) {
    const batch = args.slice(update.length).map((path) => destinations.get(path)!)
    const removals = batch
      .map(({ oldPath }) => gitReportedPath(oldPath, worktreePath, options))
      .filter((path) => pending.has(path))
    // Git updates the exact tracked destinations, then reads only deletions from stdin under the same index lock.
    await gitExecFileAsync(removals.length ? [...args, '--force-remove', '--stdin'] : args, {
      ...gitOptions,
      ...(removals.length ? { stdin: encodeGitPathspecs(removals) } : {}),
      beforeStart: () => checkRenamePaths(worktreePath, batch, removals, options)
    })
  }
  return paths
}
