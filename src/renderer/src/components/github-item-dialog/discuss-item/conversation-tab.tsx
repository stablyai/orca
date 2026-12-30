import React, { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/class-names'
import {
  filterPRCommentsByAudience,
  getPRCommentAudienceCounts,
  type PRCommentAudienceFilter
} from '../../../../../shared/source-control/review-comments/pr-comment-audience'
import { usePRBotAuthorOverrides } from '@/lib/source-control/review/pr-bot-author-overrides'
import { groupPRComments } from '../../../../../shared/source-control/review-comments/pr-comment-groups'
import { useAppStore } from '@/store/index'
import { canUseGitHubRepoContext } from '@/lib/work-items/github/github-source-runtime-context'
import { useGitHubDescriptionEdit } from '@/components/github/use-github-description-edit'
import type {
  GitHubIssueTimelineItem,
  PRComment
} from '../../../../../shared/github/comments/comment-types'
import type {
  GitHubAssignableUser,
  GitHubPRFile
} from '../../../../../shared/github/pull-requests/pull-request-types'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../../shared/github/work-items/work-item-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { GitHubDescriptionSaved } from '../../../../../shared/work-items/issue-mutation-types'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useTranslate } from '@/i18n/use-translate'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import { parseGitHubItemRepository as parseOwnerRepoFromItemUrl } from '../../../../../shared/github/work-items/work-item-target'
import { runWorkItemBodyUpdate } from '@/components/github/github-work-item-edit-mutations'
import type { GitHubItemDialogProjectOrigin } from '../load-item-details/github-item-dialog-types'
import {
  EMPTY_GITHUB_ISSUE_TIMELINE_ITEMS,
  getIssueConversationEntries
} from './issue-conversation-entries'
import { GHCommentComposer } from './gh-comment-composer'
import { ConversationTabDescription } from './conversation-tab-description'
import { ConversationTabActivity } from './conversation-tab-activity'
import { ConversationTabPRSidebar } from './conversation-tab-pr-sidebar'
import { descriptionImageUploadAddress } from './description-image-upload-address'
import { useConversationReplies } from './use-conversation-replies'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export function ConversationTab({
  item,
  repoPath,
  repoId,
  sourceContext,
  body,
  bodyUnavailable = false,
  bodyImageUrls,
  comments,
  commentsUnavailable = false,
  timelineItems,
  files,
  headSha,
  baseSha,
  loading,
  detailsLoaded,
  checks,
  localState,
  onStateChange,
  projectOrigin,
  onMutated,
  onChecksUpdated,
  onBodyUpdated,
  onCommentAdded,
  onReviewersRequested
}: {
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  body: string
  bodyUnavailable?: boolean
  bodyImageUrls?: Record<string, string>
  comments: PRComment[]
  commentsUnavailable?: boolean
  timelineItems?: GitHubIssueTimelineItem[]
  files: GitHubPRFile[]
  headSha: string | undefined
  baseSha: string | undefined
  loading: boolean
  detailsLoaded: boolean
  checks: GitHubWorkItemDetails['checks']
  localState: GitHubWorkItem['state']
  onStateChange: (state: GitHubWorkItem['state']) => void
  projectOrigin: GitHubItemDialogProjectOrigin | undefined
  onMutated: () => void
  onChecksUpdated: (checks: PRCheckDetail[], refreshedOwner?: GitHubWorkItem) => void
  onBodyUpdated: (body: string, representation?: GitHubDescriptionSaved) => void
  onCommentAdded: (comment: PRComment) => void
  onReviewersRequested: (reviewRequests: GitHubAssignableUser[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { announce, statusRegion } = useStatusAnnouncement()
  const authorLabel = item.author ?? t('auto.components.GitHubItemDialog.773ff70035', 'unknown')
  const [commentFilter, setCommentFilter] = useState<PRCommentAudienceFilter>('all')
  const descriptionEdit = useGitHubDescriptionEdit(body)
  const canUseRepoMutationContext = canUseGitHubRepoContext(repoPath, sourceContext)
  const botAuthorOverrides = usePRBotAuthorOverrides()
  const commentCounts = useMemo(
    () => getPRCommentAudienceCounts(comments, botAuthorOverrides),
    [botAuthorOverrides, comments]
  )
  const visibleComments = useMemo(
    () => filterPRCommentsByAudience(comments, commentFilter, botAuthorOverrides),
    [botAuthorOverrides, commentFilter, comments]
  )
  const visibleCommentGroups = useMemo(() => groupPRComments(visibleComments), [visibleComments])
  const resolvedTimelineItems = timelineItems ?? EMPTY_GITHUB_ISSUE_TIMELINE_ITEMS
  const issueConversationEntries = useMemo(
    () => getIssueConversationEntries(comments, resolvedTimelineItems),
    [comments, resolvedTimelineItems]
  )
  // An issue's comments share the description's read, so an empty list beside an unread one is unconfirmed.
  const issueActivityUnread =
    item.type === 'issue' && bodyUnavailable && issueConversationEntries.length === 0

  const bodySlug = useMemo(() => parseOwnerRepoFromItemUrl(item.url), [item.url])
  const prRepo = useMemo(() => resolvePullRequestRepo(item, projectOrigin), [item, projectOrigin])
  const markdownGitHubRepo = useMemo(
    () =>
      projectOrigin
        ? { owner: projectOrigin.owner, repo: projectOrigin.repo, host: projectOrigin.host }
        : bodySlug,
    [bodySlug, projectOrigin]
  )
  const canEditBody =
    item.type === 'pr'
      ? Boolean(projectOrigin || bodySlug)
      : Boolean(projectOrigin || canUseRepoMutationContext)

  const handleSaveBody = async (readDraft: (original: string) => string): Promise<void> => {
    try {
      await descriptionEdit.save(async (draft, edit) => {
        const representation = await runWorkItemBodyUpdate({
          item,
          repoPath,
          sourceContext,
          projectOrigin,
          body: draft,
          edit,
          parsedSlug: prRepo
        })
        onBodyUpdated(draft, representation)
        useAppStore.getState().recordFeatureInteraction('github-tasks')
        announce(t('auto.components.GitHubItemDialog.5221548274', 'Description updated.'))
      }, readDraft)
    } catch (err) {
      toast.error(
        readIpcErrorDetail(err) ??
          t('auto.components.GitHubItemDialog.58c73cb0d8', 'Failed to update description.')
      )
    }
  }

  const { replyingTo, toggleReply, cancelReply, postReply } = useConversationReplies({
    item,
    comments,
    visibleComments,
    canUseRepoMutationContext,
    repoPath,
    repoId,
    sourceContext,
    prRepo,
    onCommentAdded
  })

  const commentCardProps = useMemo(
    () => ({
      repoPath,
      repoId: repoId ?? item.repoId,
      sourceContext,
      prNumber: item.number,
      prRepo,
      files,
      headSha,
      baseSha,
      markdownGitHubRepo,
      onToggleReply: toggleReply,
      onReply: postReply,
      onCancelReply: cancelReply
    }),
    [
      repoPath,
      repoId,
      item.repoId,
      item.number,
      sourceContext,
      prRepo,
      files,
      headSha,
      baseSha,
      markdownGitHubRepo,
      toggleReply,
      postReply,
      cancelReply
    ]
  )

  return (
    <div
      className={cn(
        'grid min-w-0 gap-5 px-4 py-4',
        // Why: keep PR controls beside the conversation, not buried below long review threads on narrow windows.
        item.type === 'pr' && 'grid-cols-[minmax(0,1fr)_clamp(240px,38%,300px)]'
      )}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <ConversationTabDescription
          imageUploadAddress={() =>
            descriptionImageUploadAddress({
              item,
              repoPath,
              sourceContext,
              projectOrigin,
              prRepo,
              itemRepo: markdownGitHubRepo
            })
          }
          item={item}
          authorLabel={authorLabel}
          canEditBody={canEditBody}
          loading={loading}
          detailsLoaded={detailsLoaded}
          bodyEditing={descriptionEdit.editing}
          bodySaving={descriptionEdit.saving}
          bodyChanged={descriptionEdit.changed}
          body={body}
          bodyUnavailable={bodyUnavailable}
          onRetryBody={onMutated}
          bodyImageUrls={bodyImageUrls}
          resolvedBodyDraft={descriptionEdit.draft}
          markdownGitHubRepo={markdownGitHubRepo}
          setBodyDraft={descriptionEdit.setDraft}
          bodyEditStartedHere={descriptionEdit.startedHere}
          onStartEdit={descriptionEdit.start}
          onCancelEdit={descriptionEdit.close}
          onSaveBody={(readDraft) => {
            void handleSaveBody(readDraft)
          }}
        />

        {detailsLoaded && !issueActivityUnread ? (
          <ConversationTabActivity
            item={item}
            comments={comments}
            commentsUnavailable={commentsUnavailable}
            commentFilter={commentFilter}
            commentCounts={commentCounts}
            visibleComments={visibleComments}
            visibleCommentGroups={visibleCommentGroups}
            resolvedTimelineItemsLength={resolvedTimelineItems.length}
            issueConversationEntries={issueConversationEntries}
            commentCardProps={commentCardProps}
            resolvedReplyingTo={replyingTo}
            onCommentFilterChange={setCommentFilter}
          />
        ) : null}

        {detailsLoaded && canUseRepoMutationContext && (
          <GHCommentComposer
            className="mt-1"
            repoPath={repoPath ?? ''}
            repoId={repoId ?? item.repoId}
            sourceContext={sourceContext}
            issueNumber={item.number}
            itemType={item.type}
            prRepo={prRepo}
            onCommentAdded={onCommentAdded}
          />
        )}
      </div>

      {item.type === 'pr' ? (
        <ConversationTabPRSidebar
          item={item}
          repoPath={repoPath}
          sourceContext={sourceContext}
          projectOrigin={projectOrigin}
          localState={localState}
          onStateChange={onStateChange}
          onMutated={onMutated}
          loading={loading}
          detailsLoaded={detailsLoaded}
          headSha={headSha}
          checks={checks}
          onChecksUpdated={onChecksUpdated}
          onReviewersRequested={onReviewersRequested}
        />
      ) : null}
      {statusRegion}
    </div>
  )
}
