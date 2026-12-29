import { readGitCommandFailureStderr } from '#shared/git/commands/git-command-failure-text'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { gitReportedPath } from '../git-pathspec'

export async function readStagedRenameSource(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  env?: NodeJS.ProcessEnv
): Promise<string | undefined> {
  return readRenameSource(worktreePath, filePath, options, env, true)
}

export async function readUnstagedRenameSource(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  env?: NodeJS.ProcessEnv
): Promise<string | undefined> {
  return readRenameSource(worktreePath, filePath, options, env, false)
}

// A pathspec for the destination alone would hide the deletion Git needs to recognize a rename.
async function readRenameSource(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  env: NodeJS.ProcessEnv | undefined,
  staged: boolean
): Promise<string | undefined> {
  const renames = await gitExecFileAsync(
    [
      'diff',
      ...(staged ? ['--cached'] : []),
      '--relative',
      '--name-status',
      '-z',
      '--diff-filter=R',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv'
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
