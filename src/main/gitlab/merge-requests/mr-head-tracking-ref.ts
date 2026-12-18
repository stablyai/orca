import {
  gitlabMergeRequestHeadLocalRef,
  isSafeReviewHeadFetchRemote,
  isValidReviewHeadNumber
} from '../../../shared/worktree/hosted-review/review-head-tracking-ref'
import { fetchReviewHead } from '../../git/remotes/compare-base-ref-fetch'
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
  targetBranch: string,
  options: { localGitExecOptions?: LocalGitExecOptions } = {}
): Promise<{ localRef: string; compareBaseRef?: string }> {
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
  const compareBaseRef = await fetchReviewHead({
    remote,
    targetBranch,
    headRefspec: `+refs/merge-requests/${mrIid}/head:${localRef}`,
    gitOptions: localGitExecOptions,
    noTags: true
  })
  return { localRef, compareBaseRef }
}
