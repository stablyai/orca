import '../activity/worktree-card-empty-inputs'
import type { WorktreeCardPrDisplay } from './worktree-card-pr-display'

// Last-known review data; the marker lets offscreen rows drop it so reveal re-anchors its shared clock.
export const STALE_REVIEW_SHIMMER =
  'stale-review-shimmer shimmer shimmer-duration-2400 shimmer-steps-30'

export function getReviewLabel(review: WorktreeCardPrDisplay): 'MR' | 'PR' {
  return review.provider === 'gitlab' ? 'MR' : 'PR'
}

export function getProviderName(review: WorktreeCardPrDisplay): string {
  if (review.provider === 'gitlab') {
    return 'GitLab'
  }
  if (review.provider === 'bitbucket') {
    return 'Bitbucket'
  }
  if (review.provider === 'azure-devops') {
    return 'Azure DevOps'
  }
  if (review.provider === 'gitea') {
    return 'Gitea'
  }
  return 'GitHub'
}
