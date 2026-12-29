import { Suspense, useEffect } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import {
  useAppStoreFields,
  useAppStoreFieldsWhen,
  useAppStoreKey
} from '@/store/use-app-store-keys'
import { useAppStore } from '@/store/index'
import {
  dismissAppRailIntro,
  keepAppRail,
  previewAppRail,
  revertAppRailPreview,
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
export function AppRailIntroHost({ stacked }: { stacked: boolean }): React.JSX.Element | null {
  const stage = useAppStoreKey('appRailIntroStage')
  const railSaved = useAppStoreKey('settings', (settings) => settings?.experimentalAppRail === true)
  const saving = useAppStoreKey('appRailPreview', (preview) => preview?.saving)
  const introBlocked = useAppStoreFieldsWhen(
    stage === 'intro',
    [
      'activeContextualTourId',
      'activeModal',
      'worktreeCardsIntroChoice',
      'worktreeCardsMinimalDisplayIntroOpen'
    ],
    (s) =>
      s.activeContextualTourId !== null ||
      s.activeModal !== 'none' ||
      s.worktreeCardsIntroChoice !== null ||
      s.worktreeCardsMinimalDisplayIntroOpen,
    false
  )
  const tourBody = useAppStoreFields(
    ['activeContextualTourId', 'activeContextualTourStepIndex'],
    selectAppRailTourSidebarBody
  )

  useEffect(() => {
    if (stage !== null && railSaved && !saving) {
      settleAppRailIntroFromSettings()
    }
  }, [railSaved, saving, stage])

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

  if (stage === null || introBlocked) {
    return null
  }
  return (
    <Suspense fallback={null}>
      {stage === 'intro' ? (
        <AppRailIntroCard
          stacked={stacked}
          onPreview={previewAppRail}
          onDismiss={dismissAppRailIntro}
        />
      ) : (
        <AppRailIntroPreviewBar onKeep={keepAppRail} onGoBack={revertAppRailPreview} />
      )}
    </Suspense>
  )
}
