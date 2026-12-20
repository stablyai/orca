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
import {
  type IndexRemoval,
  applyIndexRemovals,
  forEachIndexEntry,
  EMPTY_BLOB_OBJECT_NAMES,
  listIntentToAddPaths
} from './selected-index-entries'
import { gitReportedPath, literalPathspec } from '../git-pathspec'
import { getRepoRelativePrefix, selectedRenameSources } from './selected-unstaged-renames'
import { ignoreAbsence, worktreeHostPaths } from './tracked-restore-guard'

async function checkRenamePaths(
  worktreePath: string,
  renames: readonly GitUnstagedRename[],
  sources: ReadonlyMap<string, string>,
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
  await forEachWithConcurrency([...sources.keys()], 16, async (source) => {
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
  const prefix = renames.length ? await getRepoRelativePrefix(worktreePath, options) : ''
  const sources = renames.length
    ? await selectedRenameSources(
        worktreePath,
        changes.map(worktreeChangePath),
        prefix,
        options,
        renames,
        'stage'
      )
    : new Map<string, string>()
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

  // update-index without --add or --remove updates only tracked files, never a replacement directory.
  const destinations = renames.map(({ path }) => gitReportedPath(path, worktreePath, options))
  await gitExecFileAsync(['update-index', '-z', '--stdin'], {
    ...gitOptions,
    stdin: encodeGitPathspecs(destinations),
    beforeStart: () => checkRenamePaths(worktreePath, renames, sources, options)
  })
  if (sources.size) {
    await stageRenameDeletions(worktreePath, prefix, sources, destinations, options)
  }
  return paths
}

async function stageRenameDeletions(
  worktreePath: string,
  prefix: string,
  sources: ReadonlyMap<string, string>,
  destinations: string[],
  options: GitRuntimeOptions
): Promise<void> {
  const missing = new Set(destinations)
  const empty: string[] = []
  const removals = new Map<string, IndexRemoval>()
  await forEachIndexEntry(
    worktreePath,
    [...destinations, ...sources.keys()],
    options,
    ({ path, mode, oid, stage }) => {
      const tracked = stage === '0' && mode !== '160000'
      if (tracked && missing.has(path)) {
        missing.delete(path)
        if (EMPTY_BLOB_OBJECT_NAMES.has(oid)) {
          empty.push(path)
        }
      }
      const expected = sources.get(path)
      if (!expected) {
        return
      }
      if (!tracked || oid !== expected) {
        throw new Error('The staged original changed. Refresh Source Control before staging.')
      }
      removals.set(path, { repoRelativePath: prefix + path, mode, expectedOid: expected })
    }
  )
  if (
    missing.size > 0 ||
    (empty.length > 0 && (await listIntentToAddPaths(worktreePath, empty, options)).size > 0)
  ) {
    throw new Error('The renamed file changed. Refresh Source Control before staging.')
  }
  await applyIndexRemovals(worktreePath, [...removals.values()], options)
}
