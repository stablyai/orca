import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { bulkPathspecCommands, gitReportedPath } from '../git-pathspec'

// Intent-to-add entries record the empty blob (SHA-1 and SHA-256 repositories).
export const EMPTY_BLOB_OBJECT_NAMES = new Set([
  'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391',
  '473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813'
])

export async function forEachIndexEntry(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions,
  visit: (entry: { path: string; mode: string; oid: string; stage: string }) => void
): Promise<void> {
  const commands = bulkPathspecCommands(
    ['ls-files', '--stage', '-z', '--'],
    filePaths,
    worktreePath,
    options
  )
  for (const args of commands) {
    const { stdout } = await gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
    // A directory may match more tracked paths than the JS argument limit.
    for (const record of stdout.split('\0')) {
      const match = /^(\d+) ([0-9a-f]+) (\d)\t(.+)$/s.exec(record)
      if (match) {
        const [, mode, oid, stage, entryPath] = match
        visit({ path: entryPath, mode, oid, stage })
      }
    }
  }
}

/** `git add -N` paths count as tracked, but restoring their empty index entry blanks the new file. */
export async function listIntentToAddPaths(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions
): Promise<Set<string>> {
  // Worktree-to-index diffs report A only for intent-to-add entries. Without --no-renames, the
  // whole-worktree fallback can pair a moved tracked file with its intent-to-add copy as R.
  const diffArgs = [
    'diff',
    '--no-renames',
    '--name-only',
    '--relative',
    '-z',
    '--diff-filter=A',
    '--'
  ]
  const commands = bulkPathspecCommands(diffArgs, filePaths, worktreePath, options)
  // Keep one subprocess per lookup: past one argv chunk, diff the whole worktree instead.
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

export type IndexRemoval = {
  repoRelativePath: string
  mode: string
  expectedOid?: string
  destination?: { repoRelativePath: string; oid: string }
}

function indexRemovalPatch({
  repoRelativePath,
  mode,
  expectedOid,
  destination
}: IndexRemoval): string {
  const oldPath = quoteGitPatchPath(`a/${repoRelativePath}`)
  const newPath = quoteGitPatchPath(`b/${repoRelativePath}`)
  const header = `diff --git ${oldPath} ${newPath}\ndeleted file mode ${mode}\n`
  if (!expectedOid) {
    return header
  }
  // A binary deletion checks the entire old blob under Git's index lock without sending its contents.
  const deletion = `${header}index ${expectedOid}..${'0'.repeat(expectedOid.length)}\nBinary files ${oldPath} and /dev/null differ\n`
  if (!destination) {
    return deletion
  }

  // An unchanged binary patch checks the destination in the same lock and preserves its mode.
  const from = quoteGitPatchPath(`a/${destination.repoRelativePath}`)
  const to = quoteGitPatchPath(`b/${destination.repoRelativePath}`)
  return `${deletion}diff --git ${from} ${to}\nindex ${destination.oid}..${destination.oid}\nBinary files ${from} and ${to} differ\n`
}

export async function applyIndexRemovals(
  worktreePath: string,
  entries: readonly IndexRemoval[],
  options: GitRuntimeOptions
): Promise<void> {
  if (!entries.length) {
    return
  }
  await gitExecFileAsync(['apply', '--cached', '-'], {
    ...gitOptionsForWorktree(worktreePath, options),
    stdin: entries.map(indexRemovalPatch).join('')
  })
}
