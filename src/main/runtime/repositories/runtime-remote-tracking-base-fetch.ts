import { GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS } from '../../../shared/git/fetch/git-fetch-auto-maintenance'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { GitExecOptions } from '../../git/command-runner/git-exec-options'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import { withRepositoryGitCause } from '../../git/repository-git-cause'
import { abortSignalWithTimeout } from '../../lib/abort-signal-with-timeout'
import type { RemoteFetchResult, RemoteTrackingBase } from './runtime-remote-fetch-controller'

export type BoundedFetchDeadline = {
  options: LocalGitExecOptions & { signal: AbortSignal }
  remainingMs: () => number
}

export async function withBoundedFetchDeadline(
  gitOptions: LocalGitExecOptions,
  timeoutMs: number,
  run: (deadline: BoundedFetchDeadline) => Promise<RemoteFetchResult>
): Promise<RemoteFetchResult> {
  const boundedMs = Math.max(0, timeoutMs)
  const expiresAt = performance.now() + boundedMs
  const signal = AbortSignal.timeout(boundedMs)
  try {
    return await run({
      options: { ...gitOptions, signal },
      remainingMs: () => Math.ceil(expiresAt - performance.now())
    })
  } catch (error) {
    if (signal.aborted) {
      return { ok: false, errorKind: 'git_error' }
    }
    throw error
  }
}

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

export async function runBoundedRemoteFetch(
  args: string[],
  options: GitExecOptions,
  timeout: number
): Promise<{ stdout: string; stderr: string }> {
  if (timeout <= 0 && !options.signal?.aborted) {
    throw new GitCommandTimeoutError(0)
  }
  // Start the deadline before Git's fetch-head lock, SSH policy probe and subprocess admission.
  const boundedTimeout = Math.max(1, timeout)
  const signal = abortSignalWithTimeout(options.signal, boundedTimeout)
  try {
    return await gitExecFileAsync(args, {
      ...options,
      timeout: boundedTimeout,
      signal,
      terminationBarrier: 'wait-for-posix-group'
    })
  } catch (error) {
    if (signal.aborted && signal.reason instanceof Error && signal.reason.name === 'TimeoutError') {
      throw new GitCommandTimeoutError(boundedTimeout)
    }
    throw error
  }
}

export function runRemoteFetch(
  repoPath: string,
  remote: string,
  gitOptions: Omit<GitExecOptions, 'cwd'>,
  timeout: number
): Promise<{ stdout: string; stderr: string }> {
  return withRepositoryGitCause(
    repoPath,
    gitOptions,
    { family: 'fetch', reason: 'remote-fetch', cache: 'miss' },
    () => runBoundedRemoteFetch(['fetch', remote], { cwd: repoPath, ...gitOptions }, timeout)
  )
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
      runBoundedRemoteFetch(
        [
          ...GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS,
          'fetch',
          '--no-tags',
          // A failed on-demand submodule fetch exits non-zero after the base ref already moved.
          '--no-recurse-submodules',
          base.remote,
          `+refs/heads/${base.branch}:${base.ref}`
        ],
        { cwd: repoPath, ...gitOptions, useConfiguredSshCommandForNetwork: true },
        timeout
      )
  )
}
