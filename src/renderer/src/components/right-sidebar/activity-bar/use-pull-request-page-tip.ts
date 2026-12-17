import { useEffect } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { requestContextualTourWhenReady } from '@/components/contextual-tours/request-contextual-tour-when-ready'

const TOUR_ID = 'pull-request-page'

/** Forced like other transition tips, so the one-time seen gate lives here. */
export function usePullRequestPageTip(showsPullRequest: boolean): void {
  const persistedUIReady = useAppStoreKey('persistedUIReady')
  const seen = useAppStoreKey('contextualToursSeenIds', (ids) => ids.includes(TOUR_ID))
  useEffect(() => {
    if (!showsPullRequest || !persistedUIReady || seen) {
      return
    }
    return requestContextualTourWhenReady({ id: TOUR_ID, source: 'pull_request_page_visible' })
  }, [showsPullRequest, persistedUIReady, seen])
}
