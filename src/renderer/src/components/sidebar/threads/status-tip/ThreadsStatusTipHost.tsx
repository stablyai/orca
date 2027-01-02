import { Suspense, useEffect } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { selectWorkspaceListShown } from '@/components/app-rail/app-rail-layout'
import { selectSidebarShowingAgents } from '@/lib/activity-center-enabled'
import { useCornerCardTurn } from '@/lib/notifications/corner-card-turns'
import { PromoCardImpression, trackPromoCard } from '@/lib/notifications/promo-card-telemetry'
import { appStoreActions } from '@/store/actions'
import { selectProactiveSurfaceBusy } from '@/store/onboarding/onboarding-settled-gate'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { showsThreadListOnly, unifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { selectProjectsListed } from '../../sidebar-section-visibility'
import { useUnifiedIntroShowing } from '../../unified-intro/launcher-intro'
import { saveUnifiedSidebarView } from '../unified/save-unified-sidebar-view'
import { useThreadsWorthGrouping } from './threads-worth-grouping'

const ThreadsStatusTipCard = lazy(() =>
  import('./ThreadsStatusTipCard').then((module) => ({ default: module.ThreadsStatusTipCard }))
)

function answer(accept: boolean): void {
  trackPromoCard('threads-status-tip', accept ? 'accepted' : 'dismissed')
  appStoreActions.markThreadsStatusTipSeen()
  if (accept) {
    saveUnifiedSidebarView({ threadGroupBy: 'agent-status' })
  }
}

/** One-time tip for people looking at the Threads view without grouping it by status; mounted once in the main window. */
export function ThreadsStatusTipHost({
  nudgesAllowed
}: {
  nudgesAllowed: boolean
}): React.JSX.Element | null {
  const seen = useAppStoreKey('threadsStatusTipSeen')
  const threadsView = useAppStoreKey('settings', showsThreadListOnly)
  const grouped = useAppStoreKey(
    'settings',
    (settings) => unifiedSidebarView(settings)?.threadGroupBy === 'agent-status'
  )
  const listShown = useAppStoreFields(
    [
      'settings',
      'orcaProfileAuthStatus',
      'activeView',
      'sidebarOpen',
      'sidebarBody',
      'appRailIntroStage'
    ],
    (s) => selectWorkspaceListShown(s) && selectProjectsListed(s) && !selectSidebarShowingAgents(s)
  )
  const busy = useAppStoreFields(
    ['activeContextualTourId', 'activeModal', 'contextualToursOnboardingVisible'],
    selectProactiveSurfaceBusy
  )
  const introducing = useUnifiedIntroShowing()
  const worthGrouping = useThreadsWorthGrouping()
  const desktop = !isPairedWebClientWindow()
  // Whoever found the option needs no tip after switching away from it.
  const found = desktop && threadsView && grouped && !seen
  useEffect(() => {
    if (found) {
      appStoreActions.markThreadsStatusTipSeen()
    }
  }, [found])
  const shown = useCornerCardTurn(
    'threads-status-tip',
    nudgesAllowed &&
      desktop &&
      !seen &&
      threadsView &&
      !grouped &&
      listShown &&
      worthGrouping &&
      !busy &&
      !introducing
  )
  return shown ? (
    <Suspense fallback={null}>
      <PromoCardImpression card="threads-status-tip" />
      <ThreadsStatusTipCard onAccept={() => answer(true)} onDismiss={() => answer(false)} />
    </Suspense>
  ) : null
}
