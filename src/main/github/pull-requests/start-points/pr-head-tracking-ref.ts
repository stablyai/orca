import { fetchReviewHead } from '../../../git/remotes/compare-base-ref-fetch'
import {
  githubPullRequestHeadLocalRef,
  isSafeReviewHeadFetchRemote,
  isValidReviewHeadNumber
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
  targetBranch: string,
  options: { localGitExecOptions?: LocalGitExecOptions } = {}
): Promise<string | undefined> {
  const sshTargetId = getRepoRoutingConnectionId(repo)
  if (sshTargetId) {
    throw new SshHostNotServedError(sshTargetId, SSH_GIT_RECONNECT_MESSAGE)
  }
  return fetchReviewHead({
    remote,
    targetBranch,
    headRefspec: `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`,
    gitOptions: options.localGitExecOptions ?? { cwd: repo.path }
  })
}

export async function fetchGitHubPullRequestHeadRef(
  repo: { path: string } & Pick<Repo, 'connectionId' | 'executionHostId'>,
  remote: string,
  prNumber: number,
  targetBranch: string,
  options: { localGitExecOptions?: LocalGitExecOptions } = {}
): Promise<{ localRef: string; compareBaseRef?: string }> {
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
  const compareBaseRef = await fetchReviewHead({
    remote,
    targetBranch,
    headRefspec: `+refs/pull/${prNumber}/head:${localRef}`,
    gitOptions: localGitExecOptions,
    noTags: true
  })
  return { localRef, compareBaseRef }
}
