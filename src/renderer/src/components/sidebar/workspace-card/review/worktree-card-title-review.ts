import { getWorkspaceAttachmentKey } from '../../../../../../shared/workspace-attachments/workspace-attachment-normalization'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import {
  workspaceReferenceReview,
  type WorkspaceReferenceDetailsMap
} from '@/lib/workspace/references/workspace-reference-details'
import { isStoredLinkForReview } from './workspace-hover-attachments'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'

/** The review a title slot with stored review links shows as one icon; null draws the stack. */
export function getWorktreeCardTitleReview(
  reviewItems: readonly WorkspaceAttachment[],
  details: WorkspaceReferenceDetailsMap | undefined,
  cardReview: WorktreeCardPrDisplay | null | undefined
): WorktreeCardPrDisplay | null {
  if (reviewItems.length !== 1) {
    return null
  }
  const item = reviewItems[0]
  // Why: a stored link outlives its merged PR when the branch opens another; the hover card
  // shows the branch's current review then, so the icon must not keep the old one.
  if (cardReview?.url && !isStoredLinkForReview(item, cardReview, details)) {
    return cardReview
  }
  const review = workspaceReferenceReview(item, details?.[getWorkspaceAttachmentKey(item)])
  return review?.url ? review : null
}
