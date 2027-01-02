import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import {
  useAppStoreFields,
  useAppStoreFieldsWhen,
  useAppStoreKey
} from '@/store/use-app-store-keys'
import { useAppStore } from '@/store/index'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useCornerCardTurn } from '@/lib/notifications/corner-card-turns'
import { isAppRailIntroAudience } from './app-rail-intro-audience'
import {
  dismissAppRailIntro,
  keepAppRail,
  previewAppRail,
  revertAppRailPreview,
  setAppRailIntroShowing,
  settleAppRailIntroFromSettings
} from './app-rail-intro-actions'
import { selectAppRailTourSidebarBody } from './app-rail-intro-tour'

const AppRailIntroCard = lazy(() =>
  import('./AppRailIntroCard').then((module) => ({ default: module.AppRailIntroCard }))
)
const AppRailIntroPreviewBar = lazy(() =>
  import('./AppRailIntroPreviewBar').then((module) => ({ default: module.AppRailIntroPreviewBar }))
)

/** Renders whichever intro surface is open; mounted once in the main window. */
export function AppRailIntroHost({
  nudgesAllowed
}: {
  nudgesAllowed: boolean
}): React.JSX.Element | null {
  const stage = useAppStoreKey('appRailIntroStage')
  const railSaved = useAppStoreKey('settings', (settings) => settings?.experimentalAppRail === true)
  const saving = useAppStoreKey('appRailPreview', (preview) => preview?.saving)
  // Turning the rail off later in a session is a choice, not a reason to introduce it.
  const [hadRail, setHadRail] = useState(railSaved)
  if (railSaved && !hadRail) {
    setHadRail(true)
  }
  const due = useAppStoreFieldsWhen(
    nudgesAllowed && !hadRail && !isWebClientLocation() && !isPairedWebClientWindow(),
    [
      'activeContextualTourId',
      'activeModal',
      'agentStatusByPaneKey',
      'appRailIntroSeen',
      'folderWorkspaces',
      'persistedUIReady',
      'repos',
      'settings'
    ],
    (s) => s.activeModal === 'none' && isAppRailIntroAudience(s),
    false
  )
  const showing = useCornerCardTurn('app-rail-intro', due)
  const tourBody = useAppStoreFields(
    ['activeContextualTourId', 'activeContextualTourStepIndex'],
    selectAppRailTourSidebarBody
  )

  useEffect(() => {
    if (stage !== null && railSaved && !saving) {
      settleAppRailIntroFromSettings()
    }
  }, [railSaved, saving, stage])
  // After the one above, which needs the stage to record the answer.
  useEffect(() => setAppRailIntroShowing(showing), [showing])

  useEffect(() => {
    // The tour opens on the inbox; its later steps are about the rail, so the list returns to workspaces.
    if (stage !== 'preview' || !tourBody) {
      return
    }
    const state = useAppStore.getState()
    if (state.activeView === 'terminal') {
      if (state.sidebarBody !== tourBody) {
        state.setSidebarBody(tourBody)
      }
      if (tourBody === 'agents' && !state.sidebarOpen) {
        state.setSidebarOpen(true)
      }
    }
  }, [tourBody, stage])

  if (stage === null || (stage === 'intro' && !showing)) {
    return null
  }
  return (
    <Suspense fallback={null}>
      {stage === 'intro' ? (
        <AppRailIntroCard onPreview={previewAppRail} onDismiss={dismissAppRailIntro} />
      ) : (
        <AppRailIntroPreviewBar onKeep={keepAppRail} onGoBack={revertAppRailPreview} />
      )}
    </Suspense>
  )
}
