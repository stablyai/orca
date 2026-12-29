import { MissingCommentDrafts } from '../discuss-item/issue-comment-body'
import React from 'react'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { ConversationTab } from '../discuss-item/conversation-tab'
import { GHEditSection } from '../edit-item-fields/gh-edit-section'
import type { GitHubItemDialogProjectOrigin } from '../load-item-details/github-item-dialog-types'
import {
  patchCachedPRChecks,
  patchCachedPRReviewRequests,
  patchCachedWorkItemBody
} from '../load-item-details/work-item-details-cache'

export function GitHubItemDialogIssueBody({
  workItem,
  acceptedRefresh,
  displayWorkItem,
  repoPath,
  effectiveRepoId,
  sourceContext,
  projectOrigin,
  details,
  detailsCacheKey,
  loading,
  detailsLoaded,
  localState,
  localLabels,
  onStateChange,
  onLabelsChange,
  onMutated,
  onUse,
  onOpenOrUse,
  attachedWorkspaceLabel,
  onCommentAdded,
  onReviewRequestsChange,
  canUseDetailsRepoContext
}: {
  acceptedRefresh?: number
  workItem: GitHubWorkItem
  displayWorkItem: GitHubWorkItem | null
  repoPath: string | null
  effectiveRepoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin?: GitHubItemDialogProjectOrigin
  details: GitHubWorkItemDetails | null
  detailsCacheKey: string | null
  loading: boolean
  detailsLoaded: boolean
  localState: GitHubWorkItem['state']
  localLabels: string[]
  onStateChange: (state: GitHubWorkItem['state']) => void
  onLabelsChange: (labels: string[]) => void
  onMutated: () => void
  onUse: (item: GitHubWorkItem) => void
  onOpenOrUse: (item: GitHubWorkItem) => void
  attachedWorkspaceLabel: string | null
  onCommentAdded: (comment: PRComment) => void
  onReviewRequestsChange?: (
    itemKey: { id: string; repoId: string },
    reviewRequests: GitHubAssignableUser[]
  ) => void
  canUseDetailsRepoContext: boolean
}): React.JSX.Element {
  const body = details?.body ?? ''
  const comments = details?.comments ?? []
  const timelineItems = details?.timelineItems ?? []
  const files = details?.files ?? []
  const checks = details?.checks ?? []

  return (
    <div className="h-full min-h-0 overflow-y-auto scrollbar-sleek bg-background">
      {/* Match header padding: this px-2 plus ConversationTab’s px-4 equals px-6. */}
      <div className="w-full px-2 py-6">
        {(canUseDetailsRepoContext || projectOrigin) && (
          <div className="mb-5 border-b border-border/60 px-4 pb-5">
            <GHEditSection
              item={displayWorkItem ?? workItem}
              acceptedRefresh={acceptedRefresh}
              repoPath={repoPath}
              repoId={effectiveRepoId}
              sourceContext={sourceContext}
              projectOrigin={projectOrigin}
              localState={localState}
              localLabels={localLabels}
              onStateChange={onStateChange}
              onLabelsChange={onLabelsChange}
              onMutated={onMutated}
              assignees={
                details
                  ? (details.item.assignees?.map((user) => user.login) ?? details.assignees ?? [])
                  : displayWorkItem?.assignees?.map((user) => user.login)
              }
              onUse={onUse}
              onOpenOrUse={onOpenOrUse}
              attachedWorkspaceLabel={attachedWorkspaceLabel}
              layout="top-columns"
            />
          </div>
        )}
        <div className="min-w-0">
          {detailsCacheKey && detailsLoaded && (
            <MissingCommentDrafts cacheKey={detailsCacheKey} comments={comments} />
          )}
          <ConversationTab
            item={displayWorkItem ?? workItem}
            repoPath={repoPath}
            repoId={effectiveRepoId}
            sourceContext={sourceContext}
            body={body}
            bodyUnavailable={details?.bodyUnavailable}
            bodyImageUrls={details?.bodyImageUrls}
            comments={comments}
            timelineItems={timelineItems}
            files={files}
            headSha={details?.headSha}
            baseSha={details?.baseSha}
            loading={loading}
            detailsLoaded={detailsLoaded}
            checks={checks}
            localState={localState}
            onStateChange={onStateChange}
            projectOrigin={projectOrigin}
            onMutated={onMutated}
            onChecksUpdated={(nextChecks) => {
              if (detailsCacheKey) {
                patchCachedPRChecks(detailsCacheKey, nextChecks)
              }
            }}
            onBodyUpdated={(nextBody, representation) => {
              if (detailsCacheKey) {
                patchCachedWorkItemBody(detailsCacheKey, nextBody, representation)
              }
            }}
            onCommentAdded={onCommentAdded}
            onReviewersRequested={(nextReviewRequests) => {
              if (detailsCacheKey) {
                patchCachedPRReviewRequests(detailsCacheKey, nextReviewRequests)
              }
              onReviewRequestsChange?.(
                { id: workItem.id, repoId: workItem.repoId },
                nextReviewRequests
              )
            }}
          />
        </div>
      </div>
    </div>
  )
}
