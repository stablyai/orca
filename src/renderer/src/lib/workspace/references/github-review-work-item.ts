import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeCardPrDisplay } from './worktree-card-pr-display'

/** The item Orca's own PR page opens for a workspace's review, or null when that page can't show it. */
export function githubReviewWorkItem(
  review: WorktreeCardPrDisplay | null | undefined,
  repo: Repo | null | undefined
): GitHubWorkItem | null {
  if (!repo || !review?.url || review.provider !== 'github') {
    return null
  }
  return {
    id: review.url,
    type: 'pr',
    number: review.number,
    title: review.title,
    state: review.state ?? 'open',
    url: review.url,
    labels: [],
    updatedAt: 'updatedAt' in review ? review.updatedAt : new Date().toISOString(),
    author: null,
    headSha: 'headSha' in review ? review.headSha : undefined,
    repoId: repo.id,
    repoHostId: getRepoExecutionHostId(repo)
  }
}
