import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import type { GitHubPRAutoMergeAction } from '@/components/github/github-pr-merge-state'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type {
  GitHubPRMergeMethod,
  PRInfo
} from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  mergeGitHubHostedReview,
  setGitHubHostedReviewAutoMerge
} from './hosted-review-github-actions'
import { translate } from '@/i18n/i18n'
import { getHostedReviewStateChangeCopy } from './hosted-review-state-change-copy'
import { buildGitHubPRStackMergeConfirmation } from './github-pr-stack-confirmation'
import { useReadyHostedReviewAction } from './use-ready-hosted-review-action'
import { useHostedReviewWriteLock } from './use-hosted-review-write-lock'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { PullRequestStatusTarget } from './pull-request-status-change'
import {
  useHostedReviewStatusAction,
  writeHostedReviewState
} from './use-hosted-review-status-action'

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
      | 'gitlabProject'
      | 'githubRepository'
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
  onRefreshReview: () => Promise<boolean | void>
}): {
  merging: boolean
  readying: boolean
  stateUpdating: 'open' | 'closed' | null
  statusPending: PullRequestStatusTarget | null
  writing: boolean
  handleSetStatus: (target: PullRequestStatusTarget, stillAllowed: () => boolean) => Promise<void>
  actionError: string | null
  handleMerge: (method?: GitHubPRMergeMethod) => Promise<void>
  handleAutoMerge: () => Promise<void>
  handleMarkReadyForReview: () => Promise<void>
  handleCloseReview: () => Promise<void>
  handleReopenReview: () => Promise<void>
} {
  const confirm = useConfirmationDialog()
  const [merging, setMerging] = useState(false)
  const [stateUpdating, setStateUpdating] = useState<'open' | 'closed' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const lock = useHostedReviewWriteLock()
  const { readying, handleMarkReadyForReview } = useReadyHostedReviewAction({
    lock,
    reviewNumber: review.number,
    gitlabProject: review.gitlabProject,
    githubPR,
    repo,
    isGitLab,
    shortLabel,
    reviewLabel,
    onRefreshReview,
    setActionError
  })

  const handleMerge = useCallback(
    async (method: GitHubPRMergeMethod = defaultMergeMethod) => {
      if (lock.isHeld()) {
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
      if (!lock.take()) {
        return
      }
      setMerging(true)
      setActionError(null)
      try {
        const result = isGitLab
          ? await gitLabApiFor({
              repoPath: repo.path,
              repoOwnerExecutionHostId: getRepoExecutionHostId(repo)
            }).mergeMR({
              repoPath: repo.path,
              repoId: repo.id,
              iid: review.number,
              projectRef: review.gitlabProject,
              method
            })
          : await mergeGitHubHostedReview({
              repo,
              prNumber: review.number,
              method,
              prRepo: githubPR?.prRepo ?? null,
              expectedHeadSha: githubPR?.headSha ?? null
            })
        if (!result.ok) {
          setActionError(codeHostErrorText(result))
        }
      } catch (err) {
        setActionError(readIpcErrorDetail(err) ?? 'Merge failed')
      } finally {
        setMerging(false)
        await onRefreshReview().catch(() => {})
        lock.release()
      }
    },
    [
      confirm,
      lock,
      githubPR?.headSha,
      githubPR?.prRepo,
      githubPR?.mergeQueueRequired,
      githubPR?.stack,
      isGitLab,
      defaultMergeMethod,
      onRefreshReview,
      repo,
      review.gitlabProject,
      review.mergeQueueRequired,
      review.number
    ]
  )

  const handleAutoMerge = useCallback(async () => {
    if (isGitLab || !autoMergeAction || !lock.take()) {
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
        prRepo: githubPR?.prRepo ?? null
      })
      if (!result.ok) {
        setActionError(codeHostErrorText(result))
      }
    } catch (err) {
      setActionError(readIpcErrorDetail(err) ?? 'Auto-merge update failed')
    } finally {
      setMerging(false)
      await onRefreshReview().catch(() => {})
      lock.release()
    }
  }, [
    lock,
    githubPR?.prRepo,
    isGitLab,
    autoMergeAction,
    defaultMergeMethod,
    onRefreshReview,
    repo,
    review.number
  ])

  const handleReviewStateChange = useCallback(
    async (nextState: 'open' | 'closed') => {
      if (stateUpdating || lock.isHeld()) {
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
      if (!confirmed || !lock.take()) {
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
        lock.release()
      }
    },
    [
      lock,
      confirm,
      githubPR,
      isGitLab,
      onRefreshReview,
      repo,
      review,
      reviewLabel,
      shortLabel,
      stateUpdating
    ]
  )

  const { statusPending, handleSetStatus } = useHostedReviewStatusAction({
    review,
    githubPR,
    repo,
    isGitLab,
    blocked: merging || readying || stateUpdating !== null,
    lock,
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
    merging,
    readying,
    stateUpdating,
    statusPending,
    writing: lock.writing,
    handleSetStatus,
    actionError,
    handleMerge,
    handleAutoMerge,
    handleMarkReadyForReview,
    handleCloseReview,
    handleReopenReview
  }
}
