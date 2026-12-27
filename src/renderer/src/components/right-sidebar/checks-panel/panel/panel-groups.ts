import type { ChecksPanelCommentMutationState } from '../comments/use-checks-panel-comment-mutations'
import type { ChecksPanelCommentResolutionState } from '../comments/use-checks-panel-comment-resolution'
import type { ChecksPanelRefreshState } from '../refresh/use-checks-panel-manual-refresh'
import type { ChecksPanelEntryRefreshAndTitleActionsState } from '../refresh/use-checks-panel-entry-refresh-and-title-actions'
import type { ChecksPanelPollingState } from '../refresh/use-checks-panel-polling'
import type { ChecksPanelAiAcknowledgementState } from '../review-actions/use-checks-panel-ai-acknowledgement'
import type { ChecksPanelAiQueueState } from '../review-actions/use-checks-panel-ai-queue'
import type { ChecksPanelBranchActionsState } from '../review-actions/use-checks-panel-branch-actions'
import type { ChecksPanelCheckAndReviewActionsState } from '../review-actions/use-checks-panel-check-and-review-actions'
import type { ChecksPanelComposerState } from '../review-actions/use-checks-panel-composer-state'
import type { ChecksPanelCreateReviewState } from '../review-actions/use-checks-panel-create-review'
import type { ChecksPanelGenerationState } from '../review-actions/use-checks-panel-generation'
import type { ChecksPanelReviewDataState } from '../review-data/use-checks-panel-review-data'
import type { ChecksPanelContextState } from '../review-state/use-checks-panel-context-state'
import type { ChecksPanelReviewState } from '../review-state/use-checks-panel-review-state'
import type { ChecksPanelControllerState } from './use-checks-panel-controller-state'

/** The panel's named groups; each hook and view picks the ones it uses. */
export type ChecksPanelGroups = ChecksPanelControllerState & {
  review: ChecksPanelContextState
  eligibility: ChecksPanelReviewState
  generation: ChecksPanelGenerationState
  composer: ChecksPanelComposerState['composer']
  activeRead: ChecksPanelComposerState['activeRead']
  polling: ChecksPanelPollingState
  reviewData: ChecksPanelReviewDataState
  manualRefresh: ChecksPanelRefreshState
  titleActions: ChecksPanelEntryRefreshAndTitleActionsState
  commentResolution: ChecksPanelCommentResolutionState
  commentActions: ChecksPanelCommentMutationState
  acknowledgement: ChecksPanelAiAcknowledgementState
  aiActions: ChecksPanelAiQueueState
  reviewActions: ChecksPanelCheckAndReviewActionsState
  branchActions: ChecksPanelBranchActionsState
  createActions: ChecksPanelCreateReviewState
}
