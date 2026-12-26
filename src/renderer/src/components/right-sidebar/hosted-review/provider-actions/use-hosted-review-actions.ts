import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import type { GitHubPRAutoMergeAction } from '@/components/github/github-pr-merge-state'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { GitHubPRMergeMethod, PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Repo } from '#shared/repository/repo-types'
import {
  mergeGitHubHostedReview,
  setGitHubHostedReviewAutoMerge
} from './hosted-review-github-actions'
import { getGitLabHostedReviewRepoSelector } from './hosted-review-gitlab-actions'
import { translate } from '@/i18n/i18n'
import { getHostedReviewStateChangeCopy } from './hosted-review-state-change-copy'
import { buildGitHubPRStackMergeConfirmation } from './github-pr-stack-confirmation'
import { useReadyHostedReviewAction } from './use-ready-hosted-review-action'
import type { HostedReviewActionState } from './use-hosted-review-action-state'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { PullRequestStatusTarget } from './pull-request-status-change'
import {
  useHostedReviewStatusAction,
  writeHostedReviewState
} from './use-hosted-review-status-action'
import { useGitLabApprovalAction } from './use-gitlab-approval-action'
import type { GitLabApprovalChange } from './hosted-review-gitlab-actions'

export type HostedReviewActionInfo = Pick<
  HostedReviewInfo,
  'provider' | 'number' | 'state' | 'status' | 'mergeable'
> &
  Partial<
    Pick<
      HostedReviewInfo,
      | 'checksSummary'
      | 'reviewDecision'
      | 'autoMergeEnabled'
      | 'autoMergeAllowed'
      | 'mergeQueueRequired'
      | 'mergeStateStatus'
      | 'githubRepository'
      | 'gitlabProject'
      | 'headSha'
      | 'approval'
    >
  >

export function useHostedReviewActions({
  review,
  githubPR,
  repo,
  isGitLab,
  shortLabel,
  reviewLabel,
  defaultMergeMethod,
  autoMergeAction,
  actionState,
  onRefreshReview
}: {
  review: HostedReviewActionInfo
  githubPR?: PRInfo | null
  repo: Repo
  isGitLab: boolean
  shortLabel: string
  reviewLabel: string
  defaultMergeMethod: GitHubPRMergeMethod
  autoMergeAction: GitHubPRAutoMergeAction | null
  actionState: HostedReviewActionState
  onRefreshReview: () => Promise<boolean | void>
}): {
  statusPending: PullRequestStatusTarget | null
  writing: boolean
  handleSetStatus: (target: PullRequestStatusTarget, stillAllowed: () => boolean) => Promise<void>
  handleMerge: (method?: GitHubPRMergeMethod) => Promise<void>
  handleAutoMerge: () => Promise<void>
  handleMarkReadyForReview: () => Promise<void>
  handleApproval: (approval: GitLabApprovalChange) => Promise<void>
  handleCloseReview: () => Promise<void>
  handleReopenReview: () => Promise<void>
} {
  const confirm = useConfirmationDialog()
  const {
    reviewActionKey,
    merging,
    setMerging,
    readying,
    stateUpdating,
    setStateUpdating,
    statusPending: actionStatusPending,
    setStatusPending,
    setActionError,
    writeLock
  } = actionState
  const { handleMarkReadyForReview } = useReadyHostedReviewAction({
    reviewNumber: review.number,
    gitlabProject: review.gitlabProject,
    githubRepository: review.githubRepository,
    githubPR,
    repo,
    isGitLab,
    shortLabel,
    reviewLabel,
    onRefreshReview,
    actionState
  })
  const { handleApproval } = useGitLabApprovalAction({
    reviewNumber: review.number,
    repo,
    projectRef: review.gitlabProject,
    onRefreshReview,
    actionState
  })

  const handleMerge = useCallback(
    async (method: GitHubPRMergeMethod = defaultMergeMethod) => {
      if (writeLock.isHeld()) {
        return
      }
      if (!isGitLab && githubPR?.stack) {
        const usesMergeQueue =
          review.mergeQueueRequired === true || githubPR.mergeQueueRequired === true
        const confirmed = await confirm(
          buildGitHubPRStackMergeConfirmation({
            stack: githubPR.stack,
            currentPRNumber: review.number,
            method,
            usesMergeQueue
          })
        )
        if (!confirmed) {
          return
        }
      }
      if (!writeLock.take()) {
        return
      }
      setMerging(true)
      setActionError(null)
      try {
        const selector = isGitLab ? getGitLabHostedReviewRepoSelector(repo) : null
        const result = selector
          ? await gitLabApiFor(selector).mergeMR({
              ...selector,
              iid: review.number,
              projectRef: review.gitlabProject,
              method,
              expectedHeadSha: review.headSha ?? null
            })
          : await mergeGitHubHostedReview({
              repo,
              prNumber: review.number,
              method,
              prRepo: githubPR?.prRepo ?? review.githubRepository ?? null,
              expectedHeadSha: githubPR?.headSha ?? null
            })
        if (!result.ok) {
          setMerging(false)
          setActionError(codeHostErrorText(result))
        }
      } catch (err) {
        setMerging(false)
        setActionError(readIpcErrorDetail(err) ?? 'Merge failed')
      } finally {
        await onRefreshReview().catch(() => {})
        setMerging(false)
        writeLock.release()
      }
    },
    [
      confirm,
      githubPR?.headSha,
      githubPR?.prRepo,
      githubPR?.mergeQueueRequired,
      githubPR?.stack,
      isGitLab,
      defaultMergeMethod,
      onRefreshReview,
      repo,
      review.githubRepository,
      review.gitlabProject,
      review.headSha,
      review.mergeQueueRequired,
      review.number,
      setActionError,
      setMerging,
      writeLock
    ]
  )

  const handleAutoMerge = useCallback(async () => {
    if (isGitLab || !autoMergeAction || !writeLock.take()) {
      return
    }
    const enabled = autoMergeAction.kind === 'enable'
    setMerging(true)
    setActionError(null)
    try {
      const result = await setGitHubHostedReviewAutoMerge({
        repo,
        prNumber: review.number,
        enabled,
        method: enabled ? defaultMergeMethod : undefined,
        prRepo: githubPR?.prRepo ?? review.githubRepository ?? null
      })
      if (!result.ok) {
        setMerging(false)
        setActionError(codeHostErrorText(result))
      }
    } catch (err) {
      setMerging(false)
      setActionError(readIpcErrorDetail(err) ?? 'Auto-merge update failed')
    } finally {
      await onRefreshReview().catch(() => {})
      setMerging(false)
      writeLock.release()
    }
  }, [
    githubPR?.prRepo,
    isGitLab,
    autoMergeAction,
    defaultMergeMethod,
    onRefreshReview,
    repo,
    review.githubRepository,
    review.number,
    setActionError,
    setMerging,
    writeLock
  ])

  const handleReviewStateChange = useCallback(
    async (nextState: 'open' | 'closed') => {
      if (stateUpdating || writeLock.isHeld()) {
        return
      }
      const isClosing = nextState === 'closed'
      const reviewRef = `${shortLabel} ${isGitLab ? '!' : '#'}${review.number}`
      const copy = getHostedReviewStateChangeCopy(isClosing, reviewRef, reviewLabel)
      const confirmed = await confirm({
        title: copy.title,
        description: copy.description,
        confirmLabel: copy.confirmLabel,
        confirmVariant: isClosing ? 'destructive' : 'default'
      })
      if (!confirmed || !writeLock.take()) {
        return
      }
      setStateUpdating(nextState)
      setActionError(null)
      try {
        const result = await writeHostedReviewState({ review, githubPR, repo, isGitLab }, nextState)
        if (!result.ok) {
          const message = codeHostErrorText(result)
          setActionError(message)
          toast.error(message)
        } else {
          toast.success(
            isClosing
              ? translate(
                  'auto.components.right.sidebar.HostedReviewActions.closedToast',
                  '{{value0}} closed',
                  { value0: shortLabel }
                )
              : translate(
                  'auto.components.right.sidebar.HostedReviewActions.377269db6f',
                  '{{value0}} reopened',
                  { value0: shortLabel }
                )
          )
        }
      } catch (err) {
        const message = readIpcErrorDetail(err) ?? copy.failure
        setActionError(message)
        toast.error(message)
      } finally {
        setStateUpdating(null)
        await onRefreshReview().catch(() => {})
        writeLock.release()
      }
    },
    [
      confirm,
      githubPR,
      isGitLab,
      onRefreshReview,
      repo,
      review,
      reviewLabel,
      setActionError,
      setStateUpdating,
      shortLabel,
      stateUpdating,
      writeLock
    ]
  )

  const { statusPending, handleSetStatus } = useHostedReviewStatusAction({
    review,
    githubPR,
    repo,
    isGitLab,
    reviewKey: reviewActionKey,
    statusPending: actionStatusPending,
    setStatusPending,
    blocked: merging || readying || stateUpdating !== null,
    lock: writeLock,
    reviewLabel,
    onRefreshReview,
    setActionError
  })

  const handleCloseReview = useCallback(async () => {
    await handleReviewStateChange('closed')
  }, [handleReviewStateChange])

  const handleReopenReview = useCallback(async () => {
    await handleReviewStateChange('open')
  }, [handleReviewStateChange])

  return {
    statusPending,
    writing: writeLock.writing,
    handleSetStatus,
    handleMerge,
    handleAutoMerge,
    handleMarkReadyForReview,
    handleApproval,
    handleCloseReview,
    handleReopenReview
  }
}
