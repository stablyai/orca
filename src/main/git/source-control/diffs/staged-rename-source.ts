import { readGitCommandFailureStderr } from '#shared/git/commands/git-command-failure-text'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { gitReportedPath } from '../git-pathspec'
import { listIntentToAddPaths } from '../mutations/intent-to-add-discard'

export async function readStagedRenameSource(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  env?: NodeJS.ProcessEnv
): Promise<string | undefined> {
  return readRenameSource(worktreePath, filePath, options, env, ['--cached'])
}

/** Compares the worktree with the index, or with `base`. Only an intent-to-add path can be a new name here. */
export async function readUnstagedRenameSource(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  env?: NodeJS.ProcessEnv,
  base?: 'HEAD'
): Promise<string | undefined> {
  if ((await listIntentToAddPaths(worktreePath, [filePath], options)).size === 0) {
    return undefined
  }
  // Looking for edits inside a submodule fails the whole scan when its repository is missing.
  return readRenameSource(worktreePath, filePath, options, env, [
    '--ignore-submodules=dirty',
    ...(base ? [base] : [])
  ])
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
