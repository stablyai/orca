import { pushHookFailureSummary } from '../../../shared/git/remotes/git-push-hook-failure'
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
import {
  gitHubSshConfigHostAlias,
  userlessScpHost
} from '../../github/repositories/github-remote-identity-parsing'
import { resolveSshConfigHostname } from '../../github/repositories/github-ssh-host-alias-resolution'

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
        // Same alias expansion that stamped the saved upstream host; ssh -G runs only on a mismatch.
        resolveSshHost: async (remoteUrl) => {
          const alias = gitHubSshConfigHostAlias(remoteUrl) ?? userlessScpHost(remoteUrl)
          if (!alias) {
            return null
          }
          const context = { repoPath: worktreePath, wslDistro: options.wslDistro }
          return (await resolveSshConfigHostname(alias, context)).hostname
        },
        ...(resolveForkParent
          ? { resolveForkParent: (originPath) => resolveForkParent(originPath, signal) }
          : {})
      }
    )
  } catch (error) {
    const message = normalizeGitErrorMessage(error, 'push')
    // Why: this lands in a toast, which has no room for a hook's output.
    throw new Error(pushHookFailureSummary(message) ?? message)
  }
}
