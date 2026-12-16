import type { GitPushTarget } from '../../../../shared/worktree/types'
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
  selected?: { number: number; pushTarget?: GitPushTarget }
): Promise<{ number: number } | null> {
  const target = selected?.pushTarget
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
  const source = await getPullRequestPushTarget(
    repoPath,
    selected.number,
    null,
    gitOptions,
    undefined,
    head
  )
  return source?.pushTarget.branchName === branchName ? { number: selected.number } : null
}
