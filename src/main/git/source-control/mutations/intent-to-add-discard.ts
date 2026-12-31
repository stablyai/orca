import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { bulkPathspecCommands, gitReportedPath } from '../git-pathspec'

// Intent-to-add entries record the empty blob (SHA-1 and SHA-256 repositories).
const EMPTY_BLOB_OBJECT_NAMES = new Set([
  'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391',
  '473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813'
])

export function isEmptyBlobObjectName(oid: string): boolean {
  return EMPTY_BLOB_OBJECT_NAMES.has(oid)
}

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

function collectIndexEntries(
  lsFilesStageOutput: string,
  entries: TrackedIndexEntries
): TrackedIndexEntries {
  // Iterate instead of spreading: tracked directories can exceed the JS argument limit.
  for (const record of lsFilesStageOutput.split('\0')) {
    const match = /^(\d+) ([0-9a-f]+) (\d)\t(.+)$/s.exec(record)
    if (!match) {
      continue
    }
    const [, mode, oid, stage, entryPath] = match
    entries.paths.push(entryPath)
    if (mode !== '160000') {
      entries.nonGitlinkPaths.add(entryPath)
    }
    // Only stage-0 empty-blob entries can be intent-to-add; unmerged stages must hit restore.
    if (stage === '0' && isEmptyBlobObjectName(oid)) {
      entries.emptyBlobModes.set(entryPath, mode)
    }
  }
  return entries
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
  const commands = bulkPathspecCommands(
    ['ls-files', '--stage', '-z', '--'],
    filePaths,
    worktreePath,
    options
  )
  for (const args of commands) {
    const { stdout } = await gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
    collectIndexEntries(stdout, entries)
  }
  return entries
}

/** `git add -N` paths count as tracked, but restoring their empty index entry blanks the new file. */
export async function listIntentToAddPaths(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions
): Promise<Set<string>> {
  // Worktree-to-index diffs report A only for intent-to-add entries. Without --no-renames, the
  // whole-worktree fallback can pair a moved tracked file with its intent-to-add copy as R.
  // Unlike `diff`, `diff-files` never runs a clean filter, which could fail; Git before 2.28 needs the flag.
  const diffArgs = [
    'diff-files',
    '--ita-invisible-in-index',
    '--no-renames',
    '--name-only',
    '--relative',
    '-z',
    '--diff-filter=A',
    '--'
  ]
  const commands = bulkPathspecCommands(diffArgs, filePaths, worktreePath, options)
  // Keep one subprocess per discard: past one argv chunk, diff the whole worktree instead.
  const { stdout } = await gitExecFileAsync(
    commands.length === 1 ? commands[0] : diffArgs,
    gitOptionsForWorktree(worktreePath, options)
  )
  const reported = new Set(stdout.split('\0'))
  return new Set(
    filePaths.filter((filePath) => reported.has(gitReportedPath(filePath, worktreePath, options)))
  )
}

function quoteGitPatchPath(filePath: string): string {
  const bytes = Buffer.from(filePath, 'utf8')
  let quoted = '"'
  for (const byte of bytes) {
    if (byte === 0x22) {
      quoted += '\\"'
    } else if (byte === 0x5c) {
      quoted += '\\\\'
    } else if (byte === 0x09) {
      quoted += '\\t'
    } else if (byte === 0x0a) {
      quoted += '\\n'
    } else if (byte === 0x0d) {
      quoted += '\\r'
    } else if (byte < 0x20 || byte >= 0x7f) {
      quoted += `\\${byte.toString(8).padStart(3, '0')}`
    } else {
      quoted += String.fromCharCode(byte)
    }
  }
  return `${quoted}"`
}

function buildEmptyIndexRemovalPatch(entries: readonly EmptyIndexRemovalTarget[]): string {
  return entries
    .map(({ repoRelativePath, mode }) => {
      const oldPath = quoteGitPatchPath(`a/${repoRelativePath}`)
      const newPath = quoteGitPatchPath(`b/${repoRelativePath}`)
      return `diff --git ${oldPath} ${newPath}\ndeleted file mode ${mode}\n`
    })
    .join('')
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
    await gitExecFileAsync(['apply', '--cached', '-'], {
      ...gitOptionsForWorktree(worktreePath, options),
      stdin: buildEmptyIndexRemovalPatch(entries)
    })
    return entries.flatMap((entry) => entry.filePaths)
  } catch (error) {
    if (!isGitApplyRejection(error)) {
      throw error
    }
    if (entries.length === 1) {
      return []
    }
    // A concurrent bulk stage can reject every entry; bisecting those costs 2N-1 applies.
    const { emptyBlobModes } = await listTrackedIndexEntries(
      worktreePath,
      entries.map((entry) => entry.filePaths[0]),
      options
    )
    const stillEmpty = entries.filter((entry) =>
      emptyBlobModes.has(gitReportedPath(entry.filePaths[0], worktreePath, options))
    )
    if (stillEmpty.length < entries.length) {
      return applyEmptyIndexRemovals(worktreePath, stillEmpty, options)
    }
    const mid = Math.floor(entries.length / 2)
    const left = await applyEmptyIndexRemovals(worktreePath, entries.slice(0, mid), options)
    const right = await applyEmptyIndexRemovals(worktreePath, entries.slice(mid), options)
    return [...left, ...right]
  }
}

export async function getRepoRelativePrefix(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<string> {
  const { stdout } = await gitExecFileAsync(
    ['rev-parse', '--show-prefix'],
    gitOptionsForWorktree(worktreePath, options)
  )
  return stdout.replace(/\r?\n$/, '')
}

/** Re-confirms intent-to-add at removal time and drops only entries still holding the empty blob. */
export async function removeIntentToAddEntries(
  worktreePath: string,
  filePaths: readonly string[],
  emptyBlobModes: ReadonlyMap<string, string>,
  options: GitRuntimeOptions = {}
): Promise<string[]> {
  // Re-check right before index mutation so files staged during validation or tracked restore stay intact.
  const stillIntentToAdd = await listIntentToAddPaths(worktreePath, filePaths, options)
  if (stillIntentToAdd.size === 0) {
    return []
  }
  const repoPrefix = await getRepoRelativePrefix(worktreePath, options)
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
