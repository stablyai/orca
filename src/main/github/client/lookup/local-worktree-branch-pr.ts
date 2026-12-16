import type { IssueSourcePreference } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeGitHubPRUrl } from '../../../../shared/worktree/github-linked-item-url'
import { linkedPRUrlRepository } from '../pull-request-lookup-candidates'
import {
  getGitHubApiRepositoryForRemote,
  getGitHubApiRepositoryForRemoteUrl
} from '../../repositories/github-api-repository-remote-probe'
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
  const head = target.remoteUrl
    ? await getGitHubApiRepositoryForRemoteUrl(repoPath, target.remoteUrl, null, gitOptions)
    : await getGitHubApiRepositoryForRemote(repoPath, target.remoteName, null, gitOptions)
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
