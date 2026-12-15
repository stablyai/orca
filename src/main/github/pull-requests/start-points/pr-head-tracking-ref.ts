import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import {
  githubPullRequestHeadLocalRef,
  isSafeReviewHeadFetchRemote,
  isValidReviewHeadNumber,
  REVIEW_HEAD_FETCH_TIMEOUT_MS
} from '../../../../shared/worktree/hosted-review/review-head-tracking-ref'
import { getReviewHeadRemoteComponent } from '../../../git/remotes/review-head-remote-identity'
import {
  SSH_GIT_RECONNECT_MESSAGE,
  SshHostNotServedError
} from '../../../providers/ssh-host-not-served-error'
import { getRepoRoutingConnectionId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'

type LocalGitExecOptions = {
  cwd: string
  wslDistro?: string
}

export async function fetchPrHeadTrackingRef(
  repo: { path: string } & Pick<Repo, 'connectionId' | 'executionHostId'>,
  remote: string,
  branch: string,
  options: { localGitExecOptions?: LocalGitExecOptions; baseRefspec?: string } = {}
): Promise<void> {
  const sshTargetId = getRepoRoutingConnectionId(repo)
  if (sshTargetId) {
    throw new SshHostNotServedError(sshTargetId, SSH_GIT_RECONNECT_MESSAGE)
  }
  await gitExecFileAsync(
    [
      'fetch',
      remote,
      `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`,
      ...(options.baseRefspec ? [options.baseRefspec] : [])
    ],
    {
      ...(options.localGitExecOptions ?? { cwd: repo.path }),
      timeout: REVIEW_HEAD_FETCH_TIMEOUT_MS
    }
  )
}

export async function fetchGitHubPullRequestHeadRef(
  repo: { path: string } & Pick<Repo, 'connectionId' | 'executionHostId'>,
  remote: string,
  prNumber: number,
  options: { localGitExecOptions?: LocalGitExecOptions; baseRefspec?: string } = {}
): Promise<string> {
  if (!isValidReviewHeadNumber(prNumber)) {
    throw new Error(`Invalid pull request number: ${String(prNumber)}`)
  }
  if (!isSafeReviewHeadFetchRemote(remote)) {
    throw new Error('Pull request fetch remote must not start with "-".')
  }
  const sshTargetId = getRepoRoutingConnectionId(repo)
  if (sshTargetId) {
    throw new SshHostNotServedError(sshTargetId, SSH_GIT_RECONNECT_MESSAGE)
  }
  const localGitExecOptions = options.localGitExecOptions ?? { cwd: repo.path }
  const remoteComponent = await getReviewHeadRemoteComponent(remote, localGitExecOptions)
  // Return the written ref so callers do not recompute its remote identity.
  const localRef = githubPullRequestHeadLocalRef(remoteComponent, prNumber)
  await gitExecFileAsync(
    [
      'fetch',
      '--no-tags',
      remote,
      `+refs/pull/${prNumber}/head:${localRef}`,
      ...(options.baseRefspec ? [options.baseRefspec] : [])
    ],
    { ...localGitExecOptions, timeout: REVIEW_HEAD_FETCH_TIMEOUT_MS }
  )
  return localRef
}
