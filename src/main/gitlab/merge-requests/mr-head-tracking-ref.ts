import {
  gitlabMergeRequestHeadLocalRef,
  isSafeReviewHeadFetchRemote,
  isValidReviewHeadNumber,
  REVIEW_HEAD_FETCH_TIMEOUT_MS
} from '../../../shared/worktree/hosted-review/review-head-tracking-ref'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { getReviewHeadRemoteComponent } from '../../git/remotes/review-head-remote-identity'
import {
  SSH_GIT_RECONNECT_MESSAGE,
  SshHostNotServedError
} from '../../providers/ssh-host-not-served-error'
import { getRepoRoutingConnectionId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'

type LocalGitExecOptions = {
  cwd: string
  wslDistro?: string
}

export async function fetchGitLabMergeRequestHeadRef(
  repo: { path: string } & Pick<Repo, 'connectionId' | 'executionHostId'>,
  remote: string,
  mrIid: number,
  options: { localGitExecOptions?: LocalGitExecOptions; baseRefspec?: string } = {}
): Promise<string> {
  if (!isValidReviewHeadNumber(mrIid)) {
    throw new Error(`Invalid merge request iid: ${String(mrIid)}`)
  }
  if (!isSafeReviewHeadFetchRemote(remote)) {
    throw new Error('Merge request fetch remote must not start with "-".')
  }
  const sshTargetId = getRepoRoutingConnectionId(repo)
  if (sshTargetId) {
    throw new SshHostNotServedError(sshTargetId, SSH_GIT_RECONNECT_MESSAGE)
  }
  const localGitExecOptions = options.localGitExecOptions ?? { cwd: repo.path }
  const remoteComponent = await getReviewHeadRemoteComponent(remote, localGitExecOptions)
  // Return the written ref so callers do not recompute its identity.
  const localRef = gitlabMergeRequestHeadLocalRef(remoteComponent, mrIid)
  await gitExecFileAsync(
    [
      'fetch',
      '--no-tags',
      remote,
      `+refs/merge-requests/${mrIid}/head:${localRef}`,
      ...(options.baseRefspec ? [options.baseRefspec] : [])
    ],
    { ...localGitExecOptions, timeout: REVIEW_HEAD_FETCH_TIMEOUT_MS }
  )
  return localRef
}
