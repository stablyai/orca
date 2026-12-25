import React, { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/class-names'
import {
  filterPRCommentsByAudience,
  getPRCommentAudienceCounts,
  type PRCommentAudienceFilter
} from '../../../../../shared/source-control/review-comments/pr-comment-audience'
import { usePRBotAuthorOverrides } from '@/lib/source-control/review/pr-bot-author-overrides'
import { groupPRComments } from '../../../../../shared/source-control/review-comments/pr-comment-groups'
import {
  getCommentReplyTargetCandidates,
  resolveCommentReplyTarget
} from '@/components/github/comment-reply-target-state'
import {
  attachPRReviewReplyParent,
  canPostPRReviewThreadReply
} from '@/components/right-sidebar/checks-panel/comments/pr-comments-ai-launch-ack'
import { buildPRCommentConversationReplyBody } from '@/components/right-sidebar/checks-panel/comments/pr-comment-conversation-reply-body'
import { useAppStore } from '@/store/index'
import { canUseGitHubRepoContext } from '@/lib/work-items/github/github-source-runtime-context'
import { getGitHubMutationTarget } from '@/components/github/github-work-item-mutation-target'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import { githubCommentImageUploadAddress } from '@/components/github/github-comment-image-upload-address'
import {
  resolveGitHubBodyDraft,
  shouldSyncGitHubBodyDraft
} from '@/components/github/github-body-draft-state'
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
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import { parseGitHubItemRepository as parseOwnerRepoFromItemUrl } from '../../../../../shared/github/work-items/work-item-target'
import {
  addIssueCommentForRepo,
  addPRReviewCommentReplyForRepo
} from '@/components/github/github-work-item-comment-mutations'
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
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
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
  onChecksUpdated: (checks: PRCheckDetail[]) => void
  onBodyUpdated: (body: string, representation?: GitHubDescriptionSaved) => void
  onCommentAdded: (comment: PRComment) => void
  onReviewersRequested: (reviewRequests: GitHubAssignableUser[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { announce, statusRegion } = useStatusAnnouncement()
  const authorLabel = item.author ?? t('auto.components.GitHubItemDialog.773ff70035', 'unknown')
  const [replyingTo, setReplyingTo] = useState<number | null>(null)
  const [commentFilter, setCommentFilter] = useState<PRCommentAudienceFilter>('all')
  const [bodyDraft, setBodyDraft] = useState(body)
  const [bodyEditing, setBodyEditing] = useState(false)
  const [bodySaving, setBodySaving] = useState(false)
  const { descriptionEdit, startDescriptionEdit, descriptionSaveFailed, descriptionSaved } =
    useGitHubDescriptionEdit()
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
  const replyTargetComments = getCommentReplyTargetCandidates(item.type, comments, visibleComments)
  const resolvedReplyingTo = resolveCommentReplyTarget(replyingTo, replyTargetComments)

  if (resolvedReplyingTo !== replyingTo) {
    // Why: filters/refetches can hide the active reply target; clear before paint so a stale composer doesn't flash for the wrong comment set.
    setReplyingTo(resolvedReplyingTo)
  }

  const resolvedBodyDraft = resolveGitHubBodyDraft(bodyDraft, body, bodyEditing)
  if (shouldSyncGitHubBodyDraft(bodyDraft, body, bodyEditing)) {
    // Why: a background refresh can change the body while the editor is closed; reconcile before paint so reopening never sees a stale draft.
    setBodyDraft(resolvedBodyDraft)
  }

  const bodySlug = useMemo(() => parseOwnerRepoFromItemUrl(item.url), [item.url])
  const prRepo = useMemo(() => resolvePullRequestRepo(item, projectOrigin), [item, projectOrigin])
  const markdownGitHubRepo = useMemo(
    () => (projectOrigin ? { owner: projectOrigin.owner, repo: projectOrigin.repo } : bodySlug),
    [bodySlug, projectOrigin]
  )
  const canEditBody =
    item.type === 'pr'
      ? Boolean(projectOrigin || bodySlug)
      : Boolean(projectOrigin || canUseRepoMutationContext)
  const bodyChanged = resolvedBodyDraft !== body

  const handleSaveBody = useCallback(async (): Promise<void> => {
    if (bodySaving || !bodyChanged) {
      setBodyEditing(false)
      return
    }
    setBodySaving(true)
    try {
      const representation = await runWorkItemBodyUpdate({
        item,
        repoPath,
        sourceContext,
        projectOrigin,
        body: resolvedBodyDraft,
        edit: descriptionEdit,
        parsedSlug: prRepo
      })
      descriptionSaved()
      onBodyUpdated(resolvedBodyDraft, representation)
      setBodyEditing(false)
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      announce(translate('auto.components.GitHubItemDialog.5221548274', 'Description updated.'))
    } catch (err) {
      descriptionSaveFailed(resolvedBodyDraft)
      toast.error(
        readIpcErrorDetail(err) ??
          translate('auto.components.GitHubItemDialog.58c73cb0d8', 'Failed to update description.')
      )
    } finally {
      setBodySaving(false)
    }
  }, [
    announce,
    bodyChanged,
    descriptionEdit,
    descriptionSaveFailed,
    descriptionSaved,
    resolvedBodyDraft,
    bodySaving,
    item,
    onBodyUpdated,
    prRepo,
    projectOrigin,
    repoPath,
    sourceContext
  ])

  const handleReply = useCallback(
    async (comment: PRComment, replyBody: string): Promise<boolean> => {
      if (!canUseRepoMutationContext) {
        toast.error(
          translate(
            'auto.components.GitHubItemDialog.745c9089ec',
            'Unable to reply without a repository path.'
          )
        )
        return false
      }
      // Reply within review threads instead of creating unrelated top-level conversation comments.
      const isReviewThreadReply = item.type === 'pr' && canPostPRReviewThreadReply(comment)
      const result = isReviewThreadReply
        ? await addPRReviewCommentReplyForRepo({
            repoPath: repoPath ?? '',
            repoId: repoId ?? item.repoId,
            sourceContext,
            prNumber: item.number,
            prRepo,
            commentId: comment.id,
            body: replyBody.trim(),
            threadId: comment.threadId,
            path: comment.path,
            line: comment.line
          })
        : await addIssueCommentForRepo({
            repoPath: repoPath ?? '',
            repoId: repoId ?? item.repoId,
            sourceContext,
            number: item.number,
            // Why: a GitHub App login carries a [bot] suffix that never resolves as a mention.
            body: buildPRCommentConversationReplyBody(comment.author, replyBody),
            type: item.type,
            prRepo
          })

      if (!result.ok) {
        toast.error(
          codeHostErrorText(result) ||
            translate('auto.components.GitHubItemDialog.283699bc82', 'Failed to post reply.')
        )
        return false
      }
      onCommentAdded(
        isReviewThreadReply ? attachPRReviewReplyParent(result.comment, comment) : result.comment
      )
      setReplyingTo((current) => (current === comment.id ? null : current))
      toast.success(translate('auto.components.GitHubItemDialog.10f4ff5be8', 'Reply posted.'))
      return true
    },
    [
      canUseRepoMutationContext,
      item.number,
      item.repoId,
      item.type,
      onCommentAdded,
      prRepo,
      repoId,
      repoPath,
      sourceContext
    ]
  )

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
      onToggleReply: (commentId: number) => {
        setReplyingTo((current) => (current === commentId ? null : commentId))
      },
      onReply: handleReply,
      onCancelReply: () => setReplyingTo(null)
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
      handleReply
    ]
  )

  return (
    <div
      className={cn(
        'grid min-w-0 gap-5 px-4 py-4',
        // Why: keep PR controls beside the conversation, not buried below long review threads on narrow windows.
        item.type === 'pr' && 'grid-cols-[minmax(0,1fr)_300px]'
      )}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <ConversationTabDescription
          imageUploadAddress={() => {
            const slug = prRepo ?? markdownGitHubRepo
            return (item.type === 'pr' || projectOrigin) && slug
              ? {
                  runtime:
                    sourceContext?.provider === 'github'
                      ? taskSourceRuntimeTarget(sourceContext)
                      : getGitHubMutationTarget(item.repoId, projectOrigin),
                  target: { kind: 'slug', ...slug, wakeWslDistro: true }
                }
              : githubCommentImageUploadAddress({
                  repoPath: repoPath ?? '',
                  repoId: item.repoId,
                  sourceContext,
                  type: item.type,
                  prRepo
                })
          }}
          item={item}
          authorLabel={authorLabel}
          canEditBody={canEditBody}
          loading={loading}
          detailsLoaded={detailsLoaded}
          bodyEditing={bodyEditing}
          bodySaving={bodySaving}
          bodyChanged={bodyChanged}
          body={body}
          bodyUnavailable={bodyUnavailable}
          onRetryBody={onMutated}
          bodyImageUrls={bodyImageUrls}
          resolvedBodyDraft={resolvedBodyDraft}
          markdownGitHubRepo={markdownGitHubRepo}
          setBodyDraft={setBodyDraft}
          setBodyEditing={(editing) => {
            startDescriptionEdit(body)
            setBodyEditing(editing)
          }}
          onSaveBody={() => {
            void handleSaveBody()
          }}
        />

        {detailsLoaded && !issueActivityUnread ? (
          <ConversationTabActivity
            item={item}
            comments={comments}
            commentFilter={commentFilter}
            commentCounts={commentCounts}
            visibleComments={visibleComments}
            visibleCommentGroups={visibleCommentGroups}
            resolvedTimelineItemsLength={resolvedTimelineItems.length}
            issueConversationEntries={issueConversationEntries}
            commentCardProps={commentCardProps}
            resolvedReplyingTo={resolvedReplyingTo}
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
