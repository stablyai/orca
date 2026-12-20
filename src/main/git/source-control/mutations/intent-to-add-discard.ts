import type { GitUnstagedRename } from '../../../../shared/git/paths/git-worktree-change'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  applyIndexRemovals,
  EMPTY_BLOB_OBJECT_NAMES,
  forEachIndexEntry,
  listIntentToAddPaths
} from './selected-index-entries'
import { gitReportedPath } from '../git-pathspec'
import { encodeGitPathspecs } from '../../../../shared/git/paths/git-pathspec-stdin'
import { getRepoRelativePrefix, selectedRenameSources } from './selected-unstaged-renames'

export type TrackedIndexEntries = {
  paths: string[]
  nonGitlinkPaths: Set<string>
  emptyBlobModes: Map<string, string>
}

export type EmptyIndexRemovalTarget = {
  repoRelativePath: string
  mode: string
  filePaths: string[]
}

export async function listTrackedIndexEntries(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions
): Promise<TrackedIndexEntries> {
  const entries: TrackedIndexEntries = {
    paths: [],
    nonGitlinkPaths: new Set(),
    emptyBlobModes: new Map()
  }
  await forEachIndexEntry(worktreePath, filePaths, options, ({ path, mode, oid, stage }) => {
    entries.paths.push(path)
    if (mode !== '160000') {
      entries.nonGitlinkPaths.add(path)
    }
    // Only stage-0 empty-blob entries can be intent-to-add; unmerged stages must hit restore.
    if (stage === '0' && EMPTY_BLOB_OBJECT_NAMES.has(oid)) {
      entries.emptyBlobModes.set(path, mode)
    }
  })
  return entries
}

function isGitApplyRejection(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 1
}

/**
 * Drops empty stage-0 index entries atomically under Git's index lock.
 * Entries concurrently staged with content fail with exit 1 and stay in the index.
 */
export async function applyEmptyIndexRemovals(
  worktreePath: string,
  entries: readonly EmptyIndexRemovalTarget[],
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  if (entries.length === 0) {
    return []
  }
  try {
    await applyIndexRemovals(worktreePath, entries, options)
    return entries.flatMap((entry) => entry.filePaths)
  } catch (error) {
    if (!isGitApplyRejection(error)) {
      throw error
    }
    if (entries.length === 1) {
      return []
    }
    const mid = Math.floor(entries.length / 2)
    const left = await applyEmptyIndexRemovals(worktreePath, entries.slice(0, mid), options)
    const right = await applyEmptyIndexRemovals(worktreePath, entries.slice(mid), options)
    return [...left, ...right]
  }
}

export async function prepareIntentToAddDiscard(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions,
  renames: readonly GitUnstagedRename[] = []
): Promise<string> {
  const repoPrefix = await getRepoRelativePrefix(worktreePath, options)
  const sources = await selectedRenameSources(
    worktreePath,
    filePaths,
    repoPrefix,
    options,
    renames,
    'discard'
  )
  if (sources.size) {
    // Without --force, checkout-index preserves a recreated source and refuses before the new file is removed.
    await gitExecFileAsync(['checkout-index', '-z', '--stdin'], {
      ...gitOptionsForWorktree(worktreePath, options),
      stdin: encodeGitPathspecs([...sources.keys()])
    })
  }
  return repoPrefix
}

/** Re-confirms intent-to-add at removal time and drops only entries still holding the empty blob. */
export async function removeIntentToAddEntries(
  worktreePath: string,
  filePaths: readonly string[],
  emptyBlobModes: ReadonlyMap<string, string>,
  options: GitRuntimeOptions,
  repoPrefix: string
): Promise<string[]> {
  // Re-check right before index mutation so files staged during validation or tracked restore stay intact.
  const stillIntentToAdd = await listIntentToAddPaths(worktreePath, filePaths, options)
  if (stillIntentToAdd.size === 0) {
    return []
  }
  const byRepoPath = new Map<string, EmptyIndexRemovalTarget>()
  for (const filePath of stillIntentToAdd) {
    const reportedPath = gitReportedPath(filePath, worktreePath, options)
    const repoRelativePath = `${repoPrefix}${reportedPath}`
    const existing = byRepoPath.get(repoRelativePath)
    if (existing) {
      existing.filePaths.push(filePath)
      continue
    }
    byRepoPath.set(repoRelativePath, {
      repoRelativePath,
      mode: emptyBlobModes.get(reportedPath) ?? '100644',
      filePaths: [filePath]
    })
  }
  return applyEmptyIndexRemovals(worktreePath, [...byRepoPath.values()], options)
}
