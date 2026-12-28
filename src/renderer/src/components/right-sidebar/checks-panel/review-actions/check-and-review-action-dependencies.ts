import type { ChecksPanelContextState } from '../review-state/use-checks-panel-context-state'
import type { ChecksPanelControllerState } from '../panel/use-checks-panel-controller-state'
import type { ChecksPanelComposerState } from './use-checks-panel-composer-state'
import type { ChecksPanelReviewState } from '../review-state/use-checks-panel-review-state'

export type ChecksPanelCheckAndReviewActionsInput = Pick<
  ChecksPanelContextState,
  | 'activeReview'
  | 'linkedAzureDevOpsPR'
  | 'linkedBitbucketPR'
  | 'linkedGiteaPR'
  | 'linkedGitLabMR'
  | 'linkedPR'
  | 'suppressedGitHubPR'
  | 'pr'
  | 'prCacheKey'
  | 'reviewActionKey'
> &
  Pick<
    ChecksPanelControllerState,
    | 'activeWorktree'
    | 'activeWorktreeId'
    | 'asyncResultKeyRef'
    | 'branch'
    | 'checks'
    | 'fetchHostedReviewForBranch'
    | 'fetchPRCheckDetails'
    | 'fetchPRChecks'
    | 'fetchPRComments'
    | 'fetchPRForBranch'
    | 'gitLabPipelineCheck'
    | 'gitLabProjectRefRef'
    | 'localExecutionScope'
    | 'openModal'
    | 'panelContextKey'
    | 'panelContextKeyRef'
    | 'repo'
    | 'repoConnectionId'
    | 'runtimeEnvironmentId'
    | 'setChecks'
    | 'setChecksError'
    | 'setChecksLoading'
    | 'setComments'
    | 'setCommentsError'
    | 'setCommentsLoading'
    | 'updateWorktreeMeta'
  > &
  Pick<ChecksPanelComposerState, 'isCurrentAsyncResult' | 'stateRequestKey'> &
  Pick<ChecksPanelReviewState, 'sourceControlAiActionsVisible'>
