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

type RenameToStage = GitUnstagedRename & { size: number }

async function checkRenamePaths(
  worktreePath: string,
  renames: readonly RenameToStage[],
  sources: ReadonlyMap<string, string>,
  options: GitRuntimeOptions
): Promise<boolean> {
  const { toHostPath } = worktreeHostPaths(worktreePath, options)
  await forEachWithConcurrency(renames, 16, async (target) => {
    const file = await lstat(toHostPath(target.path)).catch(ignoreAbsence)
    if (!file || (!file.isFile() && !file.isSymbolicLink())) {
      throw new Error('The renamed file changed. Refresh Source Control before staging.')
    }
    target.size = file.size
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
  const renames = changes
    .filter((change) => typeof change !== 'string')
    .map(({ path, oldPath }) => ({
      path: gitReportedPath(path, worktreePath, options),
      oldPath: gitReportedPath(oldPath, worktreePath, options),
      size: 0
    }))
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
  await gitExecFileAsync(['update-index', '-z', '--stdin'], {
    ...gitOptions,
    stdin: encodeGitPathspecs(renames.map(({ path }) => path)),
    beforeStart: () => checkRenamePaths(worktreePath, renames, sources, options)
  })
  if (sources.size) {
    try {
      await stageRenameDeletions(worktreePath, prefix, sources, renames, options)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`Some changes may already be staged. ${reason}`, { cause: error })
    }
  }
  return paths
}

async function stageRenameDeletions(
  worktreePath: string,
  prefix: string,
  sources: ReadonlyMap<string, string>,
  renames: readonly RenameToStage[],
  options: GitRuntimeOptions
): Promise<void> {
  const destinations = new Set(renames.map(({ path }) => path))
  const staged = new Map<string, string>()
  const empty: string[] = []
  const removals = new Map<string, IndexRemoval>()
  await forEachIndexEntry(
    worktreePath,
    [...destinations, ...sources.keys()],
    options,
    ({ path, mode, oid, stage }) => {
      const tracked = stage === '0' && mode !== '160000'
      if (tracked && destinations.has(path)) {
        staged.set(path, oid)
        if (EMPTY_BLOB_OBJECT_NAMES.has(oid)) {
          empty.push(path)
        }
      }
      const expected = sources.get(path)
      if (!expected) {
        return
      }
      if (!tracked || oid !== expected) {
        throw new Error('The staged original changed.')
      }
      removals.set(path, { repoRelativePath: prefix + path, mode, expectedOid: expected })
    }
  )
  if (
    staged.size !== destinations.size ||
    (empty.length > 0 && (await listIntentToAddPaths(worktreePath, empty, options)).size > 0)
  ) {
    throw new Error('The renamed file changed.')
  }
  // Git retains the verified destinations in memory until the patch commits.
  const batchBytes = 16 * 1024 * 1024
  let batch: IndexRemoval[] = []
  let bytes = 0
  for (const { path, oldPath, size } of renames) {
    const removal = removals.get(oldPath)
    if (!removal) {
      continue
    }
    if (batch.length && bytes + size > batchBytes) {
      await applyIndexRemovals(worktreePath, batch, options)
      batch = []
      bytes = 0
    }
    batch.push({
      ...removal,
      destination: { repoRelativePath: prefix + path, oid: staged.get(path)! }
    })
    removals.delete(oldPath)
    bytes += size
  }
  await applyIndexRemovals(worktreePath, batch, options)
}
