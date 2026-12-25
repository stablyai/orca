import { GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS } from '../../../shared/git/fetch/git-fetch-auto-maintenance'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { GitExecOptions } from '../../git/command-runner/git-exec-options'
import { withRepositoryGitCause } from '../../git/repository-git-cause'
import { abortSignalWithTimeout } from '../../lib/abort-signal-with-timeout'
import type { RemoteFetchResult, RemoteTrackingBase } from './runtime-remote-fetch-controller'

/** Create warning when a failed refresh left the add on the tracking ref fetched earlier. */
export function staleRemoteTrackingBaseWarning(
  result: RemoteFetchResult,
  base: RemoteTrackingBase,
  checkoutExistingBranch: boolean
): string | undefined {
  // A reused local branch checks out its own tip. `<remote>/HEAD` names no remote branch, so its
  // exact refresh fails even when the remote is reachable.
  if (result.ok || checkoutExistingBranch || base.branch === 'HEAD') {
    return undefined
  }
  return `Could not fetch the latest ${base.base}, so this workspace started from the copy fetched earlier and may be missing recent remote changes.`
}

export function runRemoteTrackingBaseFetch(
  repoPath: string,
  base: RemoteTrackingBase,
  gitOptions: Omit<GitExecOptions, 'cwd'>,
  timeout: number
): Promise<{ stdout: string; stderr: string }> {
  return withRepositoryGitCause(
    repoPath,
    gitOptions,
    { family: 'fetch', reason: 'base-refresh', cache: 'miss' },
    () =>
      gitExecFileAsync(
        [
          ...GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS,
          'fetch',
          '--no-tags',
          // A failed on-demand submodule fetch exits non-zero after the base ref already moved.
          '--no-recurse-submodules',
          base.remote,
          `+refs/heads/${base.branch}:${base.ref}`
        ],
        {
          cwd: repoPath,
          ...gitOptions,
          useConfiguredSshCommandForNetwork: true,
          timeout,
          // `timeout` starts at spawn; a stalled lock holder must not block the caller forever.
          admissionSignal: abortSignalWithTimeout(gitOptions.signal, timeout)
        }
      )
  )
}
