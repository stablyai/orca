import { useCallback } from 'react'
import { toast } from 'sonner'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { GitLabProjectRef } from '#shared/gitlab/gitlab-types'
import type { Repo } from '#shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { markGitHubHostedReviewReadyForReview } from './hosted-review-github-actions'
import { markGitLabHostedReviewReadyForReview } from './hosted-review-gitlab-actions'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { HostedReviewActionState } from './use-hosted-review-action-state'

export function useReadyHostedReviewAction({
  reviewNumber,
  gitlabProject,
  githubRepository,
  githubPR,
  repo,
  isGitLab,
  shortLabel,
  reviewLabel,
  onRefreshReview,
  actionState
}: {
  reviewNumber: number
  gitlabProject?: GitLabProjectRef
  githubRepository?: GitHubRepositoryIdentity
  githubPR?: PRInfo | null
  repo: Repo
  isGitLab: boolean
  shortLabel: string
  reviewLabel: string
  onRefreshReview: () => Promise<boolean | void>
  actionState: Pick<
    HostedReviewActionState,
    'readying' | 'setReadying' | 'setActionError' | 'writeLock'
  >
}): {
  handleMarkReadyForReview: () => Promise<void>
} {
  const { readying, setReadying, setActionError, writeLock } = actionState
  const handleMarkReadyForReview = useCallback(async () => {
    if (readying || !writeLock.take()) {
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
            prRepo: githubPR?.prRepo ?? githubRepository ?? null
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
      writeLock.release()
    }
  }, [
    githubPR?.prRepo,
    githubRepository,
    gitlabProject,
    isGitLab,
    onRefreshReview,
    readying,
    repo,
    reviewLabel,
    reviewNumber,
    setActionError,
    setReadying,
    shortLabel,
    writeLock
  ])

  return { handleMarkReadyForReview }
}
