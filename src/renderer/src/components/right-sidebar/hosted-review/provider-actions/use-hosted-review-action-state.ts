import { useStateByKey } from '@/hooks/use-state-by-key'

/** Held above HostedReviewActions, which unmounts while the panel shows a workspace without a review. */
export function useHostedReviewActionState(reviewActionKey: string) {
  const [merging, setMerging] = useStateByKey<boolean>(reviewActionKey, false)
  const [readying, setReadying] = useStateByKey<boolean>(reviewActionKey, false)
  const [approving, setApproving] = useStateByKey<boolean>(reviewActionKey, false)
  const [stateUpdating, setStateUpdating] = useStateByKey<'open' | 'closed' | null>(
    reviewActionKey,
    null
  )
  const [actionError, setActionError] = useStateByKey<string | null>(reviewActionKey, null)
  return {
    merging,
    setMerging,
    readying,
    setReadying,
    approving,
    setApproving,
    stateUpdating,
    setStateUpdating,
    actionError,
    setActionError
  }
}

export type HostedReviewActionState = ReturnType<typeof useHostedReviewActionState>
