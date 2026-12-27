import { GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS } from '../../../shared/git/fetch/git-fetch-auto-maintenance'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { GitExecOptions } from '../../git/command-runner/git-exec-options'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { withRepositoryGitCause } from '../../git/repository-git-cause'
import { errorMessage } from '#shared/errors/error-message'
import { gitFetchFailureReason, isExecKilledError } from '#shared/git/remotes/git-remote-error'
import type { StaleWorktreeBase } from '#shared/worktree/base-refs/stale-worktree-base'
import type { RemoteFetchResult, RemoteTrackingBase } from './runtime-remote-fetch-controller'

export type RemoteFetchFailure = { cause: 'auth' | 'network' | 'timeout' | 'other'; reason: string }

const AUTH_FAILURE_PATTERN =
  /could not read (?:Username|Password)|Authentication failed|unable to get password from user|Permission denied \(|Host key verification failed/i
const NETWORK_FAILURE_PATTERN =
  /Could not resolve (?:host|proxy)|Network is unreachable|No route to host|Failed to connect|Couldn't connect to server|Connection (?:timed out|refused|reset)|Operation timed out/i

export function classifyRemoteFetchFailure(error: unknown): RemoteFetchFailure {
  const message = errorMessage(error)
  const reason = gitFetchFailureReason(message)
  const timedOut =
    error instanceof GitCommandTimeoutError ||
    isExecKilledError(error) ||
    (error instanceof Error && error.name === 'TimeoutError')
  if (timedOut) {
    return { cause: 'timeout', reason }
  }
  if (AUTH_FAILURE_PATTERN.test(message)) {
    return { cause: 'auth', reason }
  }
  if (NETWORK_FAILURE_PATTERN.test(message)) {
    return { cause: 'network', reason }
  }
  return { cause: 'other', reason }
}

function fetchFailureAdvice(failure: RemoteFetchFailure | undefined, remote: string): string {
  switch (failure?.cause) {
    case 'auth':
      return `Check your Git credentials for ${remote}.`
    case 'network':
      return 'Check your network connection.'
    case 'timeout':
      return `The fetch timed out. Check your network connection and Git credentials for ${remote}.`
    case 'other':
    case undefined:
      return failure?.reason
        ? `Git said: ${failure.reason}`
        : `Check your network connection and Git credentials for ${remote}.`
  }
}

/** Why a create has no base to start from: this clone lacks the tracking ref and the refresh didn't bring it. */
export function missingRemoteTrackingBaseError(
  result: RemoteFetchResult,
  baseBranch: string,
  { branch, remote }: RemoteTrackingBase
): Error {
  if (result.ok) {
    return new Error(`Base ref "${baseBranch}" was not found after fetching.`)
  }
  if (result.errorKind === 'missing_remote_ref') {
    return new Error(`"${remote}" has no branch "${branch}". Choose another base branch.`)
  }
  return new Error(
    `Could not refresh base ref "${baseBranch}" from "${remote}". ${fetchFailureAdvice(result.failure, remote)}`
  )
}

/** Why the workspace is on the tracking ref fetched earlier, when a failed refresh left it there. */
export function staleRemoteTrackingBase(
  result: RemoteFetchResult,
  { base, branch, remote }: RemoteTrackingBase,
  checkoutExistingBranch: boolean
): StaleWorktreeBase | undefined {
  // A reused local branch checks out its own tip. `<remote>/HEAD` names no remote branch, so its
  // exact refresh fails even when the remote is reachable.
  if (result.ok || checkoutExistingBranch || branch === 'HEAD') {
    return undefined
  }
  if (result.errorKind === 'missing_remote_ref') {
    return {
      base,
      remote,
      cause: 'missing_branch',
      message: `${base} no longer exists on the remote, so this workspace may be out of date. Choose another base branch next time.`
    }
  }
  return {
    base,
    remote,
    cause: result.failure?.cause ?? 'other',
    ...(result.failure?.reason ? { reason: result.failure.reason } : {}),
    message: `Couldn't fetch ${base}, so this workspace may be out of date. ${fetchFailureAdvice(result.failure, remote)}`
  }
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
        { cwd: repoPath, ...gitOptions, useConfiguredSshCommandForNetwork: true, timeout }
      )
  )
}
