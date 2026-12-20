import { lstat } from 'node:fs/promises'
import { forEachWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { readGitCommandFailureStderr } from '../../../../shared/git/commands/git-command-failure-text'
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
import { gitReportedPath, literalPathspec } from '../git-pathspec'
import { getRepoRelativePrefix, selectedRenameSources } from './selected-unstaged-renames'
import { ignoreAbsence, worktreeHostPaths } from './tracked-restore-guard'

async function checkRenamePaths(
  worktreePath: string,
  renames: readonly GitUnstagedRename[],
  sources: readonly string[],
  options: GitRuntimeOptions
): Promise<boolean> {
  const { toHostPath } = worktreeHostPaths(worktreePath, options)
  // Git treats a directory pathspec as a request for the whole tree.
  await forEachWithConcurrency(renames, 16, async ({ path }) => {
    const file = await lstat(toHostPath(gitReportedPath(path, worktreePath, options)))
    if (!file.isFile() && !file.isSymbolicLink()) {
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
  const paths = changes.map(worktreeChangePath)
  const renames = changes.filter((change) => typeof change !== 'string')
  const gitOptions = gitOptionsForWorktree(worktreePath, options)
  const add = async (sources: string[]): Promise<string[]> => {
    const selected = sources.length ? [...paths, ...sources] : paths
    await gitExecFileAsync(['add', '--pathspec-from-file=-', '--pathspec-file-nul'], {
      ...gitOptions,
      stdin: encodeGitPathspecs(
        selected.map((path) => literalPathspec(path, worktreePath, options))
      ),
      beforeStart: renames.length
        ? () => checkRenamePaths(worktreePath, renames, sources, options)
        : undefined
    })
    return selected
  }
  if (!renames.length) {
    return add([])
  }
  const prefix = await getRepoRelativePrefix(worktreePath, options)
  const readSources = () =>
    selectedRenameSources(worktreePath, paths, prefix, options, renames, 'stage')
  const sources = await readSources()
  try {
    return await add(sources)
  } catch (error) {
    // A second writer can stage the deletion after status. Git rejects that whole add before writing.
    const stderr = readGitCommandFailureStderr(error)?.trimEnd()
    if (
      !sources.length ||
      !stderr?.startsWith("fatal: pathspec '") ||
      !stderr.endsWith("' did not match any files")
    ) {
      throw error
    }
    const remaining = await readSources()
    const before = new Set(sources)
    if (remaining.length >= sources.length || remaining.some((path) => !before.has(path))) {
      throw error
    }
    return add(remaining)
  }
}
