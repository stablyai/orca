import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import React, { useState, useMemo, useRef, useCallback } from 'react'
import { useReviewerInput } from '@/components/github/use-reviewer-input'
import { useReviewRequestDraft } from '@/components/github/reviewers/use-review-request-draft'
import { useReviewerPickerRows } from '@/components/github/reviewers/use-reviewer-picker-rows'
import { useAppStore } from '@/store/index'
import { useShallow } from '@/store/shallow'
import { getGitHubRepoRoutingTarget } from '@/lib/work-items/github/github-source-runtime-context'
import { useRepoAssigneesBySlug } from '@/lib/work-items/github/useGitHubSlugMetadata'
import { useTranslate } from '@/i18n/use-translate'
import {
  getGitHubPRPrimaryReviewer,
  getGitHubPRReviewerRows,
  getGitHubPRReviewLabel
} from '../../../../../../shared/github/pull-requests/pr-reviewer-display'
import { cn } from '@/lib/class-names'
import { ChevronDown } from 'lucide-react'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import type { TaskPageGitHubWorkItemMutationRunner } from '../mutations/task-page-github-work-item-mutation-types'
import { resolveTaskPullRequestRepo } from './task-page-github-review-model'
import { ReviewChipAvatar } from '../listing/Avatars'
import { createTaskPageGitHubReviewerActions } from './task-page-github-reviewer-actions'
import { TaskPageGitHubReviewerPicker } from './ReviewerPicker'
export function PRReviewCell({
  item,
  repo,
  sourceContext,
  workItemMutation
}: {
  item: GitHubWorkItem
  repo: Repo | null
  sourceContext?: TaskSourceContext | null
  workItemMutation: TaskPageGitHubWorkItemMutationRunner
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const { reviewerInput, setReviewerInput, reviewerField, setReviewerError } = useReviewerInput()
  const {
    localReviewRequests,
    setLocalReviewRequests,
    reviewerSeedUsers,
    selectedReviewerLogins,
    hasReviewerMetadata
  } = useReviewRequestDraft(item)
  const [reviewerPickerSide, setReviewerPickerSide] = useState<'top' | 'bottom'>('bottom')
  const [reviewerPickerMaxHeight, setReviewerPickerMaxHeight] = useState<number | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const ownerTarget = useAppStore(
    useShallow((s) => getGitHubRepoRoutingTarget(s, repo?.id ?? null, sourceContext))
  )
  const reviewerInputRef = useRef<HTMLInputElement | null>(null)
  const reviewerTriggerRef = useRef<HTMLButtonElement | null>(null)
  const reviewerInputFocusFrameRef = useRef<number | null>(null)
  const cancelReviewerInputFocusFrame = useCallback((): void => {
    if (reviewerInputFocusFrameRef.current === null) {
      return
    }
    cancelAnimationFrame(reviewerInputFocusFrameRef.current)
    reviewerInputFocusFrameRef.current = null
  }, [])
  const setReviewerInputNode = useCallback(
    (node: HTMLInputElement | null): void => {
      // Why: the queued picker focus is only valid while this input is mounted.
      if (!node) {
        cancelReviewerInputFocusFrame()
      }
      reviewerInputRef.current = node
    },
    [cancelReviewerInputFocusFrame]
  )

  const reviewRepo = useMemo(() => resolveTaskPullRequestRepo(item), [item])
  const reviewerMetadata = useRepoAssigneesBySlug(
    open && reviewRepo ? reviewRepo.owner : null,
    open && reviewRepo ? reviewRepo.repo : null,
    reviewerSeedUsers.map((user) => user.login),
    ownerTarget,
    reviewRepo?.host
  )
  const rows = useReviewerPickerRows({
    author: item.author,
    metadataUsers: reviewerMetadata.data,
    reviewerSeedUsers,
    selectedReviewerLogins,
    reviewerInput,
    backfillSeedNames: true
  })
  if (item.type !== 'pr') {
    return (
      <span className="text-[11px] text-muted-foreground">
        {t('auto.components.TaskPage.b1eaa18ace', 'Issue')}
      </span>
    )
  }
  const itemWithLocalReviewRequests = {
    ...item,
    reviewRequests: localReviewRequests
  }
  const primaryReviewer = getGitHubPRPrimaryReviewer(itemWithLocalReviewRequests)
  const reviewerRows = getGitHubPRReviewerRows(itemWithLocalReviewRequests)
  const extraReviewerCount = Math.max(0, reviewerRows.length - 1)
  const { handleRequestReview, requestReviewer } = createTaskPageGitHubReviewerActions({
    item,
    localReviewRequests,
    repo,
    reviewRepo,
    reviewerCandidates: rows.reviewerCandidates,
    reviewerInput,
    setReviewerError,
    selectedReviewerLogins,
    setLocalReviewRequests,
    setOpen,
    setReviewerInput,
    setSubmitting,
    sourceContext,
    ownerTarget,
    submitting,
    workItemMutation
  })
  const handleReviewerPickerOpenChange = (nextOpen: boolean): void => {
    if (nextOpen) {
      const rect = reviewerTriggerRef.current?.getBoundingClientRect()
      const gap = 8
      const availableBelow = rect ? window.innerHeight - rect.bottom - gap : 0
      const availableAbove = rect ? rect.top - gap : 0
      const nextSide = availableBelow < 240 && availableAbove > availableBelow ? 'top' : 'bottom'
      const available = nextSide === 'top' ? availableAbove : availableBelow
      setReviewerPickerSide(nextSide)
      setReviewerPickerMaxHeight(Math.max(180, Math.min(360, available || 360)))
    }
    setOpen(nextOpen)
    if (nextOpen) {
      cancelReviewerInputFocusFrame()
      reviewerInputFocusFrameRef.current = requestAnimationFrame(() => {
        reviewerInputFocusFrameRef.current = null
        reviewerInputRef.current?.focus()
      })
      return
    }
    cancelReviewerInputFocusFrame()
    setReviewerInput('')
  }
  return (
    <Popover open={open} onOpenChange={handleReviewerPickerOpenChange}>
      <PopoverTrigger asChild>
        <button
          ref={reviewerTriggerRef}
          type="button"
          disabled={!repo}
          onClick={(event) => event.stopPropagation()}
          className={cn(
            'inline-flex h-7 max-w-full items-center justify-center text-[12px] font-medium transition enabled:hover:brightness-110 disabled:cursor-default',
            primaryReviewer
              ? 'gap-1 rounded-full border border-border/40 bg-background/70 px-1.5 text-muted-foreground enabled:hover:text-foreground'
              : 'min-w-7 text-muted-foreground enabled:hover:text-foreground'
          )}
          aria-label={
            repo
              ? t(
                  'auto.components.TaskPage.editReviewersWithCurrent',
                  'Edit reviewers: {{value0}}',
                  {
                    value0: getGitHubPRReviewLabel(itemWithLocalReviewRequests)
                  }
                )
              : getGitHubPRReviewLabel(itemWithLocalReviewRequests)
          }
          title={getGitHubPRReviewLabel(itemWithLocalReviewRequests)}
        >
          {primaryReviewer ? (
            <>
              <ReviewChipAvatar reviewer={primaryReviewer} avatarHost={reviewRepo?.host} />
              {extraReviewerCount > 0 ? (
                <span className="text-[10px] tabular-nums text-muted-foreground">
                  +{extraReviewerCount}
                </span>
              ) : null}
              {repo ? <ChevronDown className="size-3 text-muted-foreground" /> : null}
            </>
          ) : (
            <span aria-hidden="true">-</span>
          )}
        </button>
      </PopoverTrigger>
      <TaskPageGitHubReviewerPicker
        handleRequestReview={handleRequestReview}
        handleReviewerPickerOpenChange={handleReviewerPickerOpenChange}
        hasReviewerMetadata={hasReviewerMetadata}
        repo={repo}
        rows={rows}
        requestReviewer={requestReviewer}
        reviewerInput={reviewerInput}
        reviewerField={reviewerField}
        reviewerMetadataError={reviewerMetadata.error}
        reviewerMetadataLoading={reviewerMetadata.loading}
        reviewerPickerMaxHeight={reviewerPickerMaxHeight}
        reviewerPickerSide={reviewerPickerSide}
        selectedReviewerLogins={selectedReviewerLogins}
        setReviewerInput={setReviewerInput}
        setReviewerInputNode={setReviewerInputNode}
        submitting={submitting}
      />
    </Popover>
  )
}
