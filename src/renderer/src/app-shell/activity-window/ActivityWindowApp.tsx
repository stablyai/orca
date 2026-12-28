import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { isManagedAuthBlocked } from '#shared/orca-profiles/orca-managed-auth-gate'
import { useDocumentAppearance } from '@/app-shell/appearance/use-document-appearance'
import {
  hasCustomWindowControls,
  hasMacTrafficLights,
  supportsLinuxTilingWindowMode
} from '@/app-shell/chrome/app-window-chrome'
import {
  observeTitleBarDialogs,
  syncTitleBarOverlayColors
} from '@/app-shell/chrome/sync-title-bar-overlay-colors'
import { useWindowControlsOverlay } from '@/app-shell/chrome/use-window-controls-overlay'
import { WindowControls } from '@/app-shell/chrome/WindowControls'
import { useAppStartupHydration } from '@/app-shell/startup/use-app-startup-hydration'
import { usePersistedUIWriter } from '@/app-shell/storage/use-persisted-ui-writer'
import { useAppShellServices } from '@/app-shell/use-app-shell-services'
import ActivityInbox from '@/components/activity/inbox/ActivityInbox'
import { useDashboardPopoutCloseShortcut } from '@/components/dashboard-popout/use-dashboard-popout-close-shortcut'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { selectActivityInboxEnabled } from '@/lib/activity-center-enabled'
import { subscribeToBotCatalog, useBotsEnabled } from '@/lib/bot-catalog'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'

import { receiveActivityWindowMirror } from '@/components/activity/window/activity-window-mirror'

type TitlebarStyle = React.CSSProperties & Record<`--window-controls-${string}`, string>

// The main window runs onboarding.
const ignoreOnboarding = (): void => {}
const ignoreBotChanges = (): void => {}

/** The Activity list alone in a window. It saves no session and draws no terminal: the other windows own those. */
export default function ActivityWindowApp(): React.JSX.Element {
  useAppShellServices()
  useAppStartupHydration(ignoreOnboarding)
  useDocumentAppearance()
  usePersistedUIWriter()
  useDashboardPopoutCloseShortcut()
  const t = useTranslate()
  const sessionReady = useAppStoreKey('workspaceSessionReady')
  const [listed, setListed] = useState(false)
  const isFullScreen = useAppStoreKey('isFullScreen')
  const readFilter = useAppStoreKey('agentsReadFilter')
  // The main window shows the managed sign-in; nothing may be read here until then.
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
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null)
  const [countTarget, setCountTarget] = useState<HTMLSpanElement | null>(null)

  // A workspace window's sidebar lists the bots; here nothing else does, and without them a bot's own finished
  // turns would list as yours and its items would not list at all.
  const botsEnabled = useBotsEnabled()
  useEffect(
    () => (botsEnabled ? subscribeToBotCatalog(ignoreBotChanges) : undefined),
    [botsEnabled]
  )

  // Startup writes this window's own (empty) tabs, so the other windows' tabs come after it.
  useEffect(
    () => (sessionReady ? receiveActivityWindowMirror(() => setListed(true)) : undefined),
    [sessionReady]
  )

  useEffect(() => {
    if (activityOff) {
      window.close()
    }
  }, [activityOff])

  useEffect(observeTitleBarDialogs, [])
  useEffect(() => {
    if (!nativeControls.active) {
      return
    }
    syncTitleBarOverlayColors({ surface: 'left-titlebar' })
    const observer = new MutationObserver(() => syncTitleBarOverlayColors())
    observer.observe(document.documentElement, { attributes: true })
    return () => observer.disconnect()
  }, [nativeControls.active])

  const drawnControlsWidth = hasCustomWindowControls ? (tilingWindowMode ? 46 : 138) : 0
  const titlebarStyle: TitlebarStyle = {
    '--window-controls-leading-width': `${nativeControls.leading}px`,
    '--window-controls-width': `${nativeControls.active ? nativeControls.trailing : drawnControlsWidth}px`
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
          ) : null}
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
