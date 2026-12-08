import type { SidebarRowPlanInputs } from '../../../../../../shared/sidebar-list/sidebar-row-plan'
import {
  prGroupOfReviewFact,
  readWorkspaceReviewFact,
  type PRCacheView
} from '../../../../../../shared/sidebar-list/feed-facts/workspace-review-facts'

/** The PR lane reader the shared builder takes, bound to the window's PR cache. */
export function createSidebarPRGroupReader(
  prCache: PRCacheView | null
): SidebarRowPlanInputs['prGroupOf'] {
  return (worktree, repo) =>
    prGroupOfReviewFact(prCache ? readWorkspaceReviewFact(worktree, repo, prCache) : null)
}
