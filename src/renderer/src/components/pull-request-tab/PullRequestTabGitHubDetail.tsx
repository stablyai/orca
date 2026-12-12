import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { CircleDot, Link2, Pencil } from 'lucide-react'
import { toast } from 'sonner'
import { ConversationDescription } from '@/components/pull-request-page/conversation/description'
import { buildMentionOptions } from '@/components/pull-request-page/mentions/options'
import { githubCommentImageUploadAddress } from '@/components/github/github-comment-image-upload-address'
import { runWorkItemBodyUpdate } from '@/components/github/github-work-item-edit-mutations'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import {
  resolveGitHubBodyDraft,
  shouldSyncGitHubBodyDraft
} from '@/components/github/github-body-draft-state'
import { useRepoAssignees } from '@/lib/work-items/github/useGitHubRepoMetadata'
import { getGitHubRepoRoutingTarget } from '@/lib/work-items/github/github-source-runtime-context'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { parseGitHubItemRepository as parseOwnerRepoFromItemUrl } from '../../../../shared/github/work-items/work-item-target'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type { GitHubAssignableUser } from '../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import type { PRComment } from '../../../../shared/github/comments/comment-types'
import { hostedReviewToGitHubWorkItem } from '@/lib/source-control/review/hosted-review-to-github-work-item'
import type { HostedReviewInfo } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'

export function usePullRequestTabWorkItem(
  activeReview: HostedReviewInfo | null,
  repo: Repo | null,
  activeWorktree: Worktree | null
): GitHubWorkItem | null {
  const headBranch = activeWorktree?.branch?.replace(/^refs\/heads\//, '') ?? null
  const reviewProvider = activeReview?.provider
  const reviewNumber = activeReview?.number
  const reviewTitle = activeReview?.title
  const reviewState = activeReview?.state
  const reviewUrl = activeReview?.url
  const reviewUpdatedAt = activeReview?.updatedAt
  const reviewHeadSha = activeReview?.headSha
  const reviewBaseRefName = activeReview?.baseRefName
  const reviewDecision = activeReview?.reviewDecision
  const repoId = repo?.id
  const repoHostId = repo?.executionHostId ?? activeWorktree?.hostId
  return useMemo(
    () =>
      reviewProvider && reviewNumber !== undefined && reviewTitle !== undefined
        ? hostedReviewToGitHubWorkItem(
            {
              provider: reviewProvider,
              number: reviewNumber,
              title: reviewTitle,
              state: reviewState,
              url: reviewUrl,
              updatedAt: reviewUpdatedAt ?? '',
              headSha: reviewHeadSha,
              baseRefName: reviewBaseRefName,
              reviewDecision
            },
            repoId,
            { branchName: headBranch, repoHostId }
          )
        : null,
    [
      headBranch,
      repoHostId,
      repoId,
      reviewBaseRefName,
      reviewDecision,
      reviewHeadSha,
      reviewNumber,
      reviewProvider,
      reviewState,
      reviewTitle,
      reviewUpdatedAt,
      reviewUrl
    ]
  )
}

export function getLinkedIssueLabel(worktree: Worktree | null): string | null {
  if (!worktree) {
    return null
  }
  return (
    worktree.linkedLinearIssue?.trim() ||
    (worktree.linkedIssue !== null ? `#${worktree.linkedIssue}` : null)
  )
}

export function PullRequestTabLinkedIssueBox({
  worktree
}: {
  worktree: Worktree
}): React.JSX.Element {
  const t = useTranslate()
  const openModal = useAppStore((s) => s.openModal)
  const label = getLinkedIssueLabel(worktree)
  const handleEditIssue = () => {
    openModal('edit-meta', {
      worktreeId: worktree.id,
      repoId: worktree.repoId,
      executionHostId: worktree.hostId,
      currentDisplayName: worktree.displayName,
      currentIssue: worktree.linkedIssue,
      currentPR: worktree.linkedPR,
      currentComment: worktree.comment,
      focus: 'issue'
    })
  }
  return (
    <div className="mb-5 flex items-center gap-2 rounded-lg border border-border/60 bg-card/40 px-3 py-2 text-xs">
      {label ? (
        <>
          <CircleDot className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="font-mono text-muted-foreground">{label}</span>
          <span className="min-w-0 flex-1 truncate text-foreground">
            {worktree.comment?.trim() || t('pullRequestTab.linkedIssue.linked', 'Linked issue')}
          </span>
          <button
            type="button"
            onClick={handleEditIssue}
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Pencil className="size-3" />
            <span>{t('pullRequestTab.linkedIssue.change', 'Change issue')}</span>
          </button>
        </>
      ) : (
        <button
          type="button"
          onClick={handleEditIssue}
          className="inline-flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground"
        >
          <Link2 className="size-3.5" />
          <span>{t('pullRequestTab.linkedIssue.link', 'Link issue')}</span>
        </button>
      )}
    </div>
  )
}

export function PullRequestTabDescription({
  item,
  repoPath,
  sourceContext,
  body,
  bodyImageUrls,
  comments,
  participants,
  loading,
  detailsLoaded,
  onBodyUpdated
}: {
  item: GitHubWorkItem
  repoPath: string | null
  sourceContext?: TaskSourceContext | null
  body: string
  bodyImageUrls?: Record<string, string>
  comments: PRComment[]
  participants: GitHubAssignableUser[]
  loading: boolean
  detailsLoaded: boolean
  onBodyUpdated: (body: string, representation?: { bodyImageUrls?: Record<string, string> }) => void
}): React.JSX.Element {
  const [bodyDraft, setBodyDraft] = useState(body)
  const [bodyEditing, setBodyEditing] = useState(false)
  const [bodySaving, setBodySaving] = useState(false)
  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null)
  const ownerTarget = useAppStore(
    useShallow((s) => getGitHubRepoRoutingTarget(s, item.repoId ?? null, sourceContext))
  )
  const repoAssignees = useRepoAssignees(
    bodyEditing ? repoPath : null,
    bodyEditing ? item.repoId : null,
    { target: ownerTarget }
  )
  const mentionOptions = useMemo(
    () =>
      bodyEditing
        ? buildMentionOptions({ item, comments, participants, assignableUsers: repoAssignees.data })
        : [],
    [bodyEditing, comments, item, participants, repoAssignees.data]
  )
  const resolvedBodyDraft = resolveGitHubBodyDraft(bodyDraft, body, bodyEditing)
  if (shouldSyncGitHubBodyDraft(bodyDraft, body, bodyEditing)) {
    setBodyDraft(resolvedBodyDraft)
  }
  useEffect(() => {
    if (!bodyEditing) {
      return
    }
    const frameId = requestAnimationFrame(() => bodyTextareaRef.current?.focus())
    return () => cancelAnimationFrame(frameId)
  }, [bodyEditing])

  const bodySlug = useMemo(() => parseOwnerRepoFromItemUrl(item.url), [item.url])
  const prRepo = useMemo(() => resolvePullRequestRepo(item, undefined), [item])
  const bodyChanged = resolvedBodyDraft !== body

  const handleSaveBody = useCallback(async (): Promise<void> => {
    if (bodySaving) {
      return
    }
    if (!bodyChanged) {
      setBodyEditing(false)
      return
    }
    setBodySaving(true)
    try {
      const representation = await runWorkItemBodyUpdate({
        item,
        repoPath,
        sourceContext,
        projectOrigin: undefined,
        body: resolvedBodyDraft,
        parsedSlug: bodySlug
      })
      onBodyUpdated(resolvedBodyDraft, representation)
      setBodyEditing(false)
      setBodySaving(false)
      toast.success(translate('auto.components.PullRequestPage.9b4190dc98', 'Description updated.'))
    } catch (err) {
      setBodySaving(false)
      toast.error(
        err instanceof Error
          ? err.message
          : translate('auto.components.PullRequestPage.d94810f652', 'Failed to update description.')
      )
    }
  }, [
    bodyChanged,
    bodySaving,
    bodySlug,
    item,
    onBodyUpdated,
    repoPath,
    resolvedBodyDraft,
    sourceContext
  ])

  const imageUploadAddress = useCallback(
    () =>
      githubCommentImageUploadAddress({
        repoId: item.repoId,
        repoPath: repoPath ?? '',
        sourceContext,
        type: 'pr',
        prRepo: prRepo ?? bodySlug
      }),
    [bodySlug, item.repoId, prRepo, repoPath, sourceContext]
  )

  return (
    <ConversationDescription
      variant="plain"
      imageUploadAddress={imageUploadAddress}
      canEditBody={Boolean(bodySlug)}
      loading={loading}
      detailsLoaded={detailsLoaded}
      bodyEditing={bodyEditing}
      bodySaving={bodySaving}
      bodyChanged={bodyChanged}
      body={body}
      bodyImageUrls={bodyImageUrls}
      resolvedBodyDraft={resolvedBodyDraft}
      bodyTextareaRef={bodyTextareaRef}
      mentionOptions={mentionOptions}
      markdownGitHubRepo={bodySlug}
      onStartEdit={() => {
        setBodyDraft(body)
        setBodyEditing(true)
      }}
      onCancelEdit={() => {
        setBodyDraft(body)
        setBodyEditing(false)
      }}
      onSave={() => void handleSaveBody()}
      onDraftChange={setBodyDraft}
    />
  )
}
