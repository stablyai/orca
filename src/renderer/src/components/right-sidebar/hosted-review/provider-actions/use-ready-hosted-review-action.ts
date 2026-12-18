import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { GitLabProjectRef } from '../../../../../../shared/gitlab/gitlab-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { markGitHubHostedReviewReadyForReview } from './hosted-review-github-actions'
import { markGitLabHostedReviewReadyForReview } from './hosted-review-gitlab-actions'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { HostedReviewWriteLock } from './use-hosted-review-write-lock'

export function useReadyHostedReviewAction({
  reviewNumber,
  gitlabProject,
  githubPR,
  repo,
  isGitLab,
  shortLabel,
  reviewLabel,
  onRefreshReview,
  setActionError,
  lock
}: {
  reviewNumber: number
  gitlabProject?: GitLabProjectRef
  githubPR?: PRInfo | null
  repo: Repo
  isGitLab: boolean
  shortLabel: string
  reviewLabel: string
  onRefreshReview: () => Promise<boolean | void>
  setActionError: (message: string | null) => void
  lock: HostedReviewWriteLock
}): {
  readying: boolean
  handleMarkReadyForReview: () => Promise<void>
} {
  const [readying, setReadying] = useState(false)
  const handleMarkReadyForReview = useCallback(async () => {
    if (readying || !lock.take()) {
      return
    }
    setReadying(true)
    setActionError(null)
    try {
      const result = isGitLab
        ? await markGitLabHostedReviewReadyForReview({
            repo,
            mrNumber: reviewNumber,
            projectRef: gitlabProject
          })
        : await markGitHubHostedReviewReadyForReview({
            repo,
            prNumber: reviewNumber,
            prRepo: githubPR?.prRepo ?? null
          })
      if (!result.ok) {
        const message = codeHostErrorText(result)
        setActionError(message)
        toast.error(message)
        return
      }
      toast.success(
        translate(
          'auto.components.right.sidebar.HostedReviewActions.readyToast',
          '{{value0}} marked ready for review',
          { value0: shortLabel }
        )
      )
    } catch (err) {
      const message =
        readIpcErrorDetail(err) ??
        translate(
          'auto.components.right.sidebar.HostedReviewActions.markReadyFailed',
          'Failed to mark {{review}} ready for review',
          { review: reviewLabel }
        )
      setActionError(message)
      toast.error(message)
    } finally {
      setReadying(false)
      await onRefreshReview().catch(() => {})
      lock.release()
    }
  }, [
    githubPR?.prRepo,
    gitlabProject,
    lock,
    isGitLab,
    onRefreshReview,
    readying,
    repo,
    reviewLabel,
    reviewNumber,
    setActionError,
    shortLabel
  ])

  return { readying, handleMarkReadyForReview }
}
