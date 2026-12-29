import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { isManagedAuthBlocked } from '#shared/orca-profiles/orca-managed-auth-gate'
import { useDocumentAppearance } from '@/app-shell/appearance/use-document-appearance'
import {
  hasCustomWindowControls,
  hasMacTrafficLights,
  resolveTrailingWindowControlsWidth,
  supportsLinuxTilingWindowMode
} from '@/app-shell/chrome/app-window-chrome'
import { useCloseTabChordClosesWindow } from '@/app-shell/chrome/close-tab-chord-closes-window'
import {
  observeTitleBarDialogs,
  syncTitleBarOverlayColors
} from '@/app-shell/chrome/sync-title-bar-overlay-colors'
import { useTitleBarOverlayThemeResync } from '@/app-shell/chrome/TitleBarOverlaySync'
import { useWindowControlsOverlay } from '@/app-shell/chrome/use-window-controls-overlay'
import { WindowControls } from '@/app-shell/chrome/WindowControls'
import { useIpcEvents } from '@/app-shell/ipc-events/useIpcEvents'
import { usePersistedUIWriter } from '@/app-shell/storage/use-persisted-ui-writer'
import { useRadixBodyPointerEventsRecovery } from '@/app-shell/useRadixBodyPointerEventsRecovery'
import ActivityInbox from '@/components/activity/inbox/ActivityInbox'
import { receiveActivityWindowMirror } from '@/components/activity/window/activity-window-mirror'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { selectActivityInboxEnabled } from '@/lib/activity-center-enabled'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useActivityWindowHydration } from './use-activity-window-hydration'

type TitlebarStyle = React.CSSProperties & Record<`--window-controls-${string}`, string>

export default function ActivityWindowApp(): React.JSX.Element {
  useIpcEvents()
  useActivityWindowHydration()
  useRadixBodyPointerEventsRecovery()
  useDocumentAppearance()
  usePersistedUIWriter()
  useCloseTabChordClosesWindow()
  const t = useTranslate()
  const [listed, setListed] = useState(false)
  const isFullScreen = useAppStoreKey('isFullScreen')
  const readFilter = useAppStoreKey('agentsReadFilter')
  const activityOff = useAppStoreFields(
    ['orcaProfileAuthStatus', 'settings', 'appRailIntroStage'],
    (s) =>
      isManagedAuthBlocked(s.orcaProfileAuthStatus) ||
      (s.settings !== null && !selectActivityInboxEnabled(s))
  )
  const signInUnknown = useAppStoreKey(
    'orcaProfileAuthStatus',
    (status) => window.api.orcaProfiles?.initialManagedDevice === true && status === null
  )
  const tilingWindowMode = useAppStoreKey(
    'settings',
    (settings) => supportsLinuxTilingWindowMode && settings?.linuxTilingWindowMode === true
  )
  const nativeControls = useWindowControlsOverlay(isFullScreen)
  useTitleBarOverlayThemeResync(nativeControls.active)
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null)
  const [countTarget, setCountTarget] = useState<HTMLSpanElement | null>(null)

  useEffect(() => receiveActivityWindowMirror(() => setListed(true)), [])

  useEffect(() => {
    if (activityOff) {
      window.close()
    }
  }, [activityOff])

  useEffect(() => {
    if (!nativeControls.active) {
      return
    }
    syncTitleBarOverlayColors({ surface: 'left-titlebar' })
    return observeTitleBarDialogs()
  }, [nativeControls.active])

  const titlebarStyle: TitlebarStyle = {
    '--window-controls-leading-width': `${nativeControls.leading}px`,
    '--window-controls-width': resolveTrailingWindowControlsWidth(nativeControls, tilingWindowMode)
  }
  return (
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <div className="app-layout bg-worktree-sidebar text-worktree-sidebar-foreground">
          <header className="titlebar-left" style={titlebarStyle}>
            {hasMacTrafficLights && !isFullScreen ? (
              <div className="titlebar-traffic-light-pad" />
            ) : null}
            <div className="window-controls-leading-spacer" />
            <h1 className="flex min-w-0 flex-1 items-center gap-1 px-2 text-xs font-semibold text-muted-foreground/80">
              <span className="truncate">{t('appRail.activity', 'Activity')}</span>
              <span ref={setCountTarget} className="flex shrink-0 items-center empty:hidden" />
            </h1>
            <div
              ref={setActionsTarget}
              className="titlebar-no-drag flex h-6 shrink-0 items-center gap-1 pr-2"
            />
            <div className="window-controls-titlebar-spacer" />
          </header>
          {listed && !activityOff && !signInUnknown ? (
            <ActivityInbox
              actionsTarget={actionsTarget}
              countTarget={countTarget}
              readFilter={readFilter}
              setReadFilter={appStoreActions.setAgentsReadFilter}
            />
          ) : activityOff ? null : (
            <p className="px-6 py-10 text-center text-xs text-muted-foreground">
              {t('activityInbox.windowLoading', 'Loading agents from your windows…')}
            </p>
          )}
        </div>
        {hasCustomWindowControls && !nativeControls.active ? (
          <WindowControls closeOnly={tilingWindowMode} />
        ) : null}
      </ConfirmationDialogProvider>
      {createPortal(
        <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />,
        document.body
      )}
    </TooltipProvider>
  )
}
