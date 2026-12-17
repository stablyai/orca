import { useEffect } from 'react'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { isContextualTourSessionConsumed } from '@/store/slices/ui/ui-slice-tour-actions'
import { requestContextualTourWhenReady } from '@/components/contextual-tours/request-contextual-tour-when-ready'

const TOUR_ID = 'pull-request-page'

const GATE_FIELDS = [
  'persistedUIReady',
  'contextualToursSeenIds',
  'contextualToursStartedThisSession',
  'activeContextualTourId',
  'activeModal',
  'contextualToursOnboardingVisible',
  'contextualToursBlockingSurfaceVisible'
] as const

/** Forced like other transition tips, so the seen and session gates live here. */
export function usePullRequestPageTip(showsPullRequest: boolean): void {
  // Why blockers are deps: a tip blocked on the first PR visit retries once they clear, not on a later unrelated change.
  const canStart = useAppStoreFields(
    GATE_FIELDS,
    (s) =>
      s.persistedUIReady &&
      !s.contextualToursSeenIds.includes(TOUR_ID) &&
      !isContextualTourSessionConsumed(s, TOUR_ID) &&
      s.activeContextualTourId === null &&
      s.activeModal === 'none' &&
      !s.contextualToursOnboardingVisible &&
      !s.contextualToursBlockingSurfaceVisible
  )
  // Each workspace visit retries, e.g. when the tab was in the overflow menu last time.
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  useEffect(() => {
    if (!showsPullRequest || !canStart) {
      return
    }
    return requestContextualTourWhenReady({ id: TOUR_ID, source: 'pull_request_page_visible' })
  }, [showsPullRequest, canStart, activeWorktreeId])
}
