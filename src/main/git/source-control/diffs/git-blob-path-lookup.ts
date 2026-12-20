import { isMissingGitBlobPath } from '../../../../shared/git/diff/git-blob-absence'
import { readGitCommandFailureStderr } from '../../../../shared/git/commands/git-command-failure-text'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../command-runner/git-exec-file'
import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { literalPathspec } from '../git-pathspec'
import { MAX_GIT_SHOW_BYTES } from '../git-show-max-bytes'

/** Resolve the worktree's path inside its enclosing repo (`''` at root, `'sub/'` in a subdir). */
export async function readWorktreeRepoPrefix(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<string | null> {
  if (options.signal?.aborted) {
    return null
  }
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--show-prefix'],
      gitReadOptionsForWorktree(worktreePath, options)
    )
    return stdout.replace(/\r?\n$/, '')
  } catch {
    return null
  }
}

export async function verifyMissingBlobPath(
  error: unknown,
  worktreePath: string,
  gitPath: string,
  repoPath: string,
  options: GitRuntimeOptions,
  rev?: string
): Promise<boolean> {
  if (isMissingGitBlobPath(error, repoPath, rev)) {
    return true
  }
  if (
    typeof error !== 'object' ||
    error === null ||
    !('code' in error) ||
    error.code !== 128 ||
    readGitCommandFailureStderr(error)?.replace(/\r?\n$/, '') !==
      `fatal: Not a valid object name ${rev ?? ''}:${repoPath}` ||
    options.signal?.aborted
  ) {
    return false
  }
  // Older cat-file omits path diagnostics; only an empty successful listing proves absence.
  return (await listPathEntry(worktreePath, rev, gitPath, options))?.length === 0
}

/** The index entry (no `rev`) or tree entry at `gitPath`; undefined when Git could not list it. */
export async function listPathEntry(
  worktreePath: string,
  rev: string | undefined,
  gitPath: string,
  options: GitRuntimeOptions,
  env?: NodeJS.ProcessEnv
): Promise<Buffer | undefined> {
  if (rev?.startsWith('-')) {
    return undefined
  }
  const pathspec = literalPathspec(gitPath, worktreePath, options)
  try {
    const { stdout } = await gitExecFileAsyncBuffer(
      rev === undefined
        ? ['ls-files', '--stage', '-z', '--', pathspec]
        : ['ls-tree', '-z', rev, '--', pathspec],
      { ...gitReadOptionsForWorktree(worktreePath, options), env, maxBuffer: MAX_GIT_SHOW_BYTES }
    )
    return stdout
  } catch {
    return undefined
  }
}
