import { useCallback } from 'react'
import { toast } from 'sonner'
import type { HostedReviewInfo } from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { Repo } from '#shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  type GitLabApprovalChange,
  setGitLabHostedReviewApproval
} from './hosted-review-gitlab-actions'
import type { HostedReviewActionState } from './use-hosted-review-action-state'

export function useGitLabApprovalAction({
  review,
  repo,
  onRefreshReview,
  actionState
}: {
  review: Pick<HostedReviewInfo, 'number' | 'headSha' | 'gitlabProject'>
  repo: Repo
  onRefreshReview: () => Promise<boolean | void>
  actionState: Pick<HostedReviewActionState, 'setApproving' | 'setActionError' | 'writeLock'>
}): {
  handleApproval: (approval: GitLabApprovalChange) => Promise<void>
} {
  const { setApproving, setActionError, writeLock } = actionState
  const handleApproval = useCallback(
    async (approval: GitLabApprovalChange) => {
      if (!writeLock.take()) {
        return
      }
      setApproving(true)
      setActionError(null)
      try {
        const result = await setGitLabHostedReviewApproval({
          repo,
          mrNumber: review.number,
          approval,
          expectedHeadSha: review.headSha,
          projectRef: review.gitlabProject
        })
        if (!result.ok) {
          const message = codeHostErrorText(result)
          setActionError(message)
          toast.error(message)
        }
      } catch (err) {
        const message =
          readIpcErrorDetail(err) ??
          translate(
            'auto.components.right.sidebar.GitLabApprovalAction.failed',
            'Failed to update approval'
          )
        setActionError(message)
        toast.error(message)
      }
      // Refresh after a failure too; a lost response may still have changed the approval.
      await onRefreshReview().catch(() => {})
      setApproving(false)
      writeLock.release()
    },
    [
      onRefreshReview,
      repo,
      review.gitlabProject,
      review.headSha,
      review.number,
      setActionError,
      setApproving,
      writeLock
    ]
  )
  return { handleApproval }
}
