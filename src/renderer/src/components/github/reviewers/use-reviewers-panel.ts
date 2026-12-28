import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { resolvePullRequestRepo } from '@/components/github/github-work-item-identity'
import type { GitHubWorkItemProjectOrigin } from '@/components/github/github-work-item-identity'
import { useReviewerInput } from '@/components/github/use-reviewer-input'
import { useRepoAssignees } from '@/lib/work-items/github/useGitHubRepoMetadata'
import { useRepoAssigneesBySlug } from '@/lib/work-items/github/useGitHubSlugMetadata'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { ReviewersPanelSurface } from './reviewers-panel-surface'
import { removeReviewers, requestReviewers } from './submit-reviewer-mutation'
import { useReviewRequestDraft } from './use-review-request-draft'
import { useReviewerPickerRows } from './use-reviewer-picker-rows'

export type ReviewersPanelInput = {
  item: GitHubWorkItem
  repoPath: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin?: GitHubWorkItemProjectOrigin
  onReviewersRequested: (reviewRequests: GitHubAssignableUser[]) => void
  onMutated: () => void
}

export function useReviewersPanel({
  item,
  repoPath,
  sourceContext,
  projectOrigin,
  onReviewersRequested,
  onMutated,
  ownerTarget,
  surface,
  announce
}: ReviewersPanelInput & {
  ownerTarget: RuntimeClientTarget
  surface: ReviewersPanelSurface
  announce: (message: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const { reviewerInput, setReviewerInput, reviewerField, setReviewerError } = useReviewerInput()
  const submittingRef = useRef(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const focusFrameRef = useRef<number | null>(null)
  const mountedRef = useRef(true)

  const cancelInputFocus = useCallback((): void => {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current)
      focusFrameRef.current = null
    }
  }, [])

  const scheduleInputFocus = useCallback((): void => {
    if (!mountedRef.current) {
      return
    }
    cancelInputFocus()
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null
      inputRef.current?.focus()
    })
  }, [cancelInputFocus])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cancelInputFocus()
    }
  }, [cancelInputFocus])

  const draft = useReviewRequestDraft(item)
  const { localReviewRequests, reviewerSeedUsers, selectedReviewerLogins } = draft
  const reviewRepo = useMemo(
    () => resolvePullRequestRepo(item, projectOrigin),
    [item, projectOrigin]
  )
  const metadataBySlug = useRepoAssigneesBySlug(
    open && reviewRepo ? reviewRepo.owner : null,
    open && reviewRepo ? reviewRepo.repo : null,
    reviewerSeedUsers.map((user) => user.login),
    ownerTarget,
    reviewRepo?.host
  )
  const metadataByPath = useRepoAssignees(
    open && !reviewRepo ? repoPath : null,
    open && !reviewRepo ? item.repoId : null,
    // Read only while the popover the user opened is open, so it may start a stopped WSL distro.
    { target: ownerTarget, wakeWslDistro: true }
  )
  const metadata = reviewRepo ? metadataBySlug : metadataByPath
  const rows = useReviewerPickerRows({
    author: item.author,
    metadataUsers: metadata.data,
    reviewerSeedUsers,
    selectedReviewerLogins,
    reviewerInput,
    backfillSeedNames: false
  })

  const mutationContext = {
    surface,
    item,
    repoPath,
    sourceContext,
    ownerTarget,
    reviewRepo,
    submitting,
    submittingRef,
    mountedRef,
    localReviewRequests,
    selectedReviewerLogins,
    reviewerCandidates: rows.reviewerCandidates,
    reviewerInput,
    setSubmitting,
    setLocalReviewRequests: draft.setLocalReviewRequests,
    setReviewerInput,
    setReviewerError,
    onReviewersRequested,
    onMutated,
    announce
  }

  return {
    open,
    submitting,
    canRequestReview: !!repoPath || ownerTarget.kind === 'environment',
    reviewerInput,
    setReviewerInput,
    reviewerField,
    inputRef,
    localReviewRequests,
    selectedReviewerLogins,
    hasReviewerMetadata: draft.hasReviewerMetadata,
    metadataLoading: metadata.loading,
    metadataError: metadata.error,
    rows,
    onOpenChange: (nextOpen: boolean): void => {
      setOpen(nextOpen)
      if (nextOpen) {
        scheduleInputFocus()
        return
      }
      setReviewerInput('')
    },
    requestTypedReviewers: (): void => void requestReviewers(mutationContext),
    removeReviewer: (login: string): void => void removeReviewers(mutationContext, [login]),
    toggleReviewer: async (reviewer: GitHubAssignableUser): Promise<void> => {
      await (selectedReviewerLogins.has(reviewer.login.toLowerCase())
        ? removeReviewers(mutationContext, [reviewer.login])
        : requestReviewers(mutationContext, [reviewer.login]))
      scheduleInputFocus()
    }
  }
}
