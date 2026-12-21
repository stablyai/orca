import type { IssueSourcePreference } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeGitHubPRUrl } from '../../../../shared/worktree/github-linked-item-url'
import { linkedPRUrlRepository } from '../pull-request-lookup-candidates'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { gitExecOptions } from '../../../git/refs/resolution/repo-default-base-ref'
import { findTrackedPushTargetRemoteUrl } from '../../../git/remotes/worktree-push-target-setup'
import { getGitHubApiRepositoryForRemoteUrl } from '../../repositories/github-api-repository-remote-probe'
import { getPRForBranch } from './get-pr-for-branch'
import { getPullRequestPushTarget } from './pull-request-push-target'

export async function getLocalGitHubPrForBranch(
  repoPath: string,
  branchName: string,
  gitOptions: { wslDistro?: string },
  selected?: {
    number: number
    request: Pick<Worktree, 'linkedWorkItem' | 'linkedItems' | 'pushTarget'>
    preference?: IssueSourcePreference
  }
): Promise<{ number: number } | null> {
  const target = selected?.request.pushTarget
  if (!selected || !target || target.remoteName === 'origin' || target.branchName !== branchName) {
    return Object.keys(gitOptions).length > 0
      ? getPRForBranch(repoPath, branchName, null, null, null, { localGitExecOptions: gitOptions })
      : getPRForBranch(repoPath, branchName)
  }

  // Before checkout the branch has no tracking config, so an origin-scoped lookup misses fork heads.
  const remoteUrl = await findTrackedPushTargetRemoteUrl(
    (args, cwd) => gitExecFileAsync(args, gitExecOptions(cwd, gitOptions)),
    repoPath,
    target
  )
  if (!remoteUrl) {
    return null
  }
  const head = await getGitHubApiRepositoryForRemoteUrl(repoPath, remoteUrl, null, gitOptions)
  if (!head) {
    return null
  }
  const url = getWorktreeGitHubPRUrl(selected.request, selected.number)
  const base = await linkedPRUrlRepository(repoPath, url, selected.number, null, gitOptions)
  if (url && !base) {
    return null
  }
  const source = await getPullRequestPushTarget(
    repoPath,
    selected.number,
    null,
    gitOptions,
    selected.preference,
    { head, base }
  )
  return source?.pushTarget.branchName === branchName ? { number: selected.number } : null
}
