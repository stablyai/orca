import type { AppState } from '@/store/types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { Translate } from '@/i18n/use-translate'
import {
  deriveWorktreeCardPrDisplay,
  getWorktreeReviewCacheKeys
} from './worktree-card-pr-derivation'

export const getWorktreeCardReviewCacheKeys = getWorktreeReviewCacheKeys

export function resolveWorktreeCardReview(
  worktree: Worktree,
  hostedReviewEntry: AppState['hostedReviewCache'][string] | undefined,
  prCacheEntry: AppState['prCache'][string] | undefined,
  t?: Translate
) {
  return {
    linkedGitHubPR: worktree.linkedPR ?? null,
    linkedGitLabMR: worktree.linkedGitLabMR ?? null,
    linkedBitbucketPR: worktree.linkedBitbucketPR ?? null,
    linkedAzureDevOpsPR: worktree.linkedAzureDevOpsPR ?? null,
    linkedGiteaPR: worktree.linkedGiteaPR ?? null,
    ...deriveWorktreeCardPrDisplay(worktree, hostedReviewEntry, prCacheEntry, t)
  }
}
