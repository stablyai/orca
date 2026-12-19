import React from 'react'
import {
  useHostedReviewActionModel,
  type HostedReviewActionModel,
  type PullRequestPrimaryAiAction
} from '../../hosted-review/provider-actions/HostedReviewActions'
import { usePullRequestHeaderActions } from '../../hosted-review/provider-actions/use-pull-request-header-actions'
import type { PullRequestHeaderAccess } from '../../hosted-review/provider-actions/use-pull-request-header-status-items'
import type { ChecksPanelActiveContentModel } from './active-content-props'
import { PullRequestSidebarHeader } from './pull-request-sidebar-header'

/** One action owner per review, so every header action shares pending writes and errors. */
export function PullRequestActionScope({
  model,
  children
}: {
  model: Omit<ChecksPanelActiveContentModel, 'titleInputRef'>
  children: (actions: HostedReviewActionModel) => React.ReactNode
}) {
  const actions = useHostedReviewActionModel({
    review: model.activeReview!,
    githubPR: model.pr,
    repo: model.repo!,
    worktree: model.activeWorktree!,
    onRefreshReview: model.refreshHostedReviewAfterMutation
  })
  return <>{children(actions)}</>
}

export function PullRequestHeaderWithActions({
  model,
  actions,
  titleInputRef,
  aiBlocker,
  hasPendingChecks,
  onBack,
  hideLinkActions,
  hideDeleteWorkspace,
  access,
  author,
  authorAvatarUrl,
  createdAt,
  detailsLoading,
  coldComments
}: {
  model: Omit<ChecksPanelActiveContentModel, 'titleInputRef'>
  actions: HostedReviewActionModel
  titleInputRef: React.RefObject<HTMLInputElement | null>
  aiBlocker: PullRequestPrimaryAiAction | null
  hasPendingChecks: boolean
  onBack?: () => void
  hideLinkActions?: boolean
  hideDeleteWorkspace?: boolean
  access: PullRequestHeaderAccess
  author?: string | null
  authorAvatarUrl?: string | null
  createdAt?: string | null
  detailsLoading?: boolean
  coldComments?: boolean
}) {
  const review = model.activeReview!
  const worktree = model.activeWorktree!
  const { inlineActions, overflow, actionError } = usePullRequestHeaderActions({
    review,
    worktree,
    actions,
    aiBlocker,
    hasPendingChecks,
    hideDeleteWorkspace,
    access,
    commentsPending: model.sourceControlAiActionsVisible && coldComments
  })
  return (
    <PullRequestSidebarHeader
      {...{
        review,
        model,
        titleInputRef,
        onBack,
        hideLinkActions,
        inlineActions,
        overflow,
        actionError,
        author,
        authorAvatarUrl,
        createdAt,
        detailsLoading
      }}
    />
  )
}
