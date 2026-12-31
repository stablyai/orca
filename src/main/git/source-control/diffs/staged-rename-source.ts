import { readGitCommandFailureStderr } from '#shared/git/commands/git-command-failure-text'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { gitReportedPath } from '../git-pathspec'
import { listIntentToAddPaths } from '../mutations/intent-to-add-discard'

// Looking for edits inside a submodule fails the whole scan when its repository is missing.
const WORKTREE_COMPARISON = ['--ignore-submodules=dirty']

export async function readStagedRenameSource(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  env?: NodeJS.ProcessEnv
): Promise<string | undefined> {
  return readRenameSource(worktreePath, filePath, options, env, ['--cached'])
}

/** The index path an intent-to-add file was moved from. */
export async function readUnstagedRenameSource(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  env?: NodeJS.ProcessEnv
): Promise<string | undefined> {
  if ((await listIntentToAddPaths(worktreePath, [filePath], options)).size === 0) {
    return undefined
  }
  return readWorktreeRenameSource(worktreePath, filePath, options, env)
}

/** The HEAD path of a file whose index entry is empty: intent-to-add, or staged with no content. */
export async function readEmptyEntryHeadSource(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  env?: NodeJS.ProcessEnv
): Promise<string | undefined> {
  if ((await listIntentToAddPaths(worktreePath, [filePath], options)).size === 0) {
    return readStagedRenameSource(worktreePath, filePath, options, env)
  }
  const direct = await readWorktreeRenameSource(worktreePath, filePath, options, env, ['HEAD'])
  if (direct) {
    return direct
  }
  // Staged and unstaged edits together can differ too much from HEAD for Git to pair them directly.
  const moved = await readWorktreeRenameSource(worktreePath, filePath, options, env)
  return moved && ((await readStagedRenameSource(worktreePath, moved, options, env)) ?? moved)
}

// The scan also reads other edited files. If one of them fails (a broken clean filter), show this one as new.
async function readWorktreeRenameSource(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  env: NodeJS.ProcessEnv | undefined,
  revision: readonly string[] = []
): Promise<string | undefined> {
  try {
    return await readRenameSource(worktreePath, filePath, options, env, [
      ...WORKTREE_COMPARISON,
      ...revision
    ])
  } catch {
    options.signal?.throwIfAborted()
    return undefined
  }
}

// A pathspec for the destination alone would hide the deletion Git needs to recognize a rename.
async function readRenameSource(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  env: NodeJS.ProcessEnv | undefined,
  comparison: readonly string[]
): Promise<string | undefined> {
  const renames = await gitExecFileAsync(
    [
      // A refresh runs the clean filter of every edited file and rewrites the index.
      '-c',
      'diff.autoRefreshIndex=false',
      'diff',
      '--relative',
      '--name-status',
      '-z',
      '--diff-filter=R',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      ...comparison,
      '--'
    ],
    { ...gitReadOptionsForWorktree(worktreePath, options), env }
  )
  const fields = renames.stdout.split('\0')
  const target = gitReportedPath(filePath, worktreePath, options)
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (fields[i + 2] === target) {
      return fields[i + 1]
    }
  }
  return undefined
}

/** An offline scan of a partial clone cannot compare a blob Git never fetched; Git before 2.45 names the refused transport. */
export function isUnfetchedBlobError(error: unknown): boolean {
  return /^fatal: (?:could not fetch [0-9a-f]+ from promisor remote|transport '.*' not allowed)$/m.test(
    readGitCommandFailureStderr(error) ?? ''
  )
}
