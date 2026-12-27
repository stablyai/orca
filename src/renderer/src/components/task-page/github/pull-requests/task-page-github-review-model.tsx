import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../../shared/github/repositories/repository-identity'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { sameGitHubOwnerRepo } from '@/components/github/IssueSourceIndicator'
import { parseGitHubIssueOrPRLink } from '../../../../../../shared/github/repositories/links'
import { githubProjectHost } from '../../../../../../shared/github/projects/project-identity'
export function sameOptionalGitHubOwnerRepo(
  left: GitHubOwnerRepo | null | undefined,
  right: GitHubOwnerRepo | null | undefined
): boolean {
  const leftValue = left ?? null
  const rightValue = right ?? null
  return leftValue === null && rightValue === null
    ? true
    : sameGitHubOwnerRepo(leftValue, rightValue)
}

// Why: URL fallback preserves enterprise hosts before prRepo hydrates.
export function resolveTaskPullRequestRepo(
  item: Pick<GitHubWorkItem, 'prRepo' | 'url'>
): GitHubOwnerRepo | null {
  const repo = item.prRepo ?? parseGitHubIssueOrPRLink(item.url)?.slug ?? null
  return repo
    ? {
        ...repo,
        host: githubProjectHost(repo.host)
      }
    : null
}
