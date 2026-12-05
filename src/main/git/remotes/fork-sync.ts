import { normalizeGitErrorMessage } from '../../../shared/git/remotes/git-remote-error'
import {
  syncForkDefaultBranch,
  type GitForkSyncExpectedUpstream,
  type GitForkSyncResult
} from '../../../shared/git/remotes/git-fork-sync'

import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { abortSignalWithTimeout } from '../../lib/abort-signal-with-timeout'

export type GitSyncForkOptions = GitRuntimeOptions & {
  resolveForkParent?: (
    originPath: string,
    signal: AbortSignal
  ) => Promise<GitForkSyncExpectedUpstream | null>
}

export async function gitSyncForkDefaultBranch(
  worktreePath: string,
  expectedUpstream: GitForkSyncExpectedUpstream,
  options: GitSyncForkOptions = {}
): Promise<GitForkSyncResult> {
  const signal = abortSignalWithTimeout(options.signal, 60_000)
  const { resolveForkParent } = options
  try {
    return await syncForkDefaultBranch(
      (args) =>
        gitExecFileAsync(args, {
          ...gitOptionsForWorktree(worktreePath, options),
          timeout: 60_000,
          signal
        }),
      {
        expectedUpstream,
        ...(resolveForkParent
          ? { resolveForkParent: (originPath) => resolveForkParent(originPath, signal) }
          : {})
      }
    )
  } catch (error) {
    throw new Error(normalizeGitErrorMessage(error, 'push'))
  }
}
