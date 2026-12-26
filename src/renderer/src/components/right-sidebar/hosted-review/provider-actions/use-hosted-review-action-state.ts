import { useStateByKey } from '@/hooks/use-state-by-key'
import type { PullRequestStatusTarget } from './pull-request-status-change'
import { useHostedReviewWriteLock } from './use-hosted-review-write-lock'

/** Held above HostedReviewActions, which unmounts while the panel shows a workspace without a review. */
export function useHostedReviewActionState(reviewActionKey: string) {
  const [merging, setMerging] = useStateByKey<boolean>(reviewActionKey, false)
  const [readying, setReadying] = useStateByKey<boolean>(reviewActionKey, false)
  const [approving, setApproving] = useStateByKey<boolean>(reviewActionKey, false)
  const [stateUpdating, setStateUpdating] = useStateByKey<'open' | 'closed' | null>(
    reviewActionKey,
    null
  )
  const [statusPending, setStatusPending] = useStateByKey<PullRequestStatusTarget | null>(
    reviewActionKey,
    null
  )
  const [actionError, setActionError] = useStateByKey<string | null>(reviewActionKey, null)
  const writeLock = useHostedReviewWriteLock(reviewActionKey)
  return {
    reviewActionKey,
    merging,
    setMerging,
    readying,
    setReadying,
    approving,
    setApproving,
    stateUpdating,
    setStateUpdating,
    statusPending,
    setStatusPending,
    actionError,
    setActionError,
    writeLock
  }
}

export type HostedReviewActionState = ReturnType<typeof useHostedReviewActionState>
