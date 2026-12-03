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
import { fetchGitHubForkParent } from '../../github/client/fetch/repo-slug-upstream'

export async function gitSyncForkDefaultBranch(
  worktreePath: string,
  expectedUpstream: GitForkSyncExpectedUpstream,
  options: GitRuntimeOptions = {}
): Promise<GitForkSyncResult> {
  const signal = abortSignalWithTimeout(options.signal, 60_000)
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
        resolveForkParent: () =>
          fetchGitHubForkParent(worktreePath, null, {
            localGitExecOptions: {
              ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
              ...(options.admissionTier ? { admissionTier: options.admissionTier } : {})
            },
            signal
          })
      }
    )
  } catch (error) {
    throw new Error(normalizeGitErrorMessage(error, 'push'))
  }
}
