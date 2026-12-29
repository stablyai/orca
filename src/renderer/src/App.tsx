import { MemberRefusalLine } from '@/components/bots/member-refusal-line'
import { PluginUpdateReviewHost } from './components/plugins/dialogs/PluginUpdateReviewHost'
import { useCallback, useEffect, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from './components/dismiss/confirmation/confirmation-dialog'
import { BrowserWebAuthnAccountDialog } from './components/browser-pane/page-prompts/browser-webauthn-account-dialog'
import { BrowserExtensionInstallDialog } from './components/browser-pane/page-prompts/browser-extension-install-dialog'
import { BrowserPagePrompts } from './components/browser-pane/page-prompts/browser-page-prompts'
import { LinkRoutingPreferenceDialogProvider } from './components/link-actions/link-routing-preference-dialog'
import PinnedTabCloseDialog from './components/terminal-pane/layout/close/PinnedTabCloseDialog'
import RunningTerminalCloseDialog from './components/terminal-pane/layout/close/RunningTerminalCloseDialog'
import BotFollowUpsChangeDialog from './components/bots/settings-view/BotFollowUpsChangeDialog'
import WorktreeBaseFallbackDialog from './components/sidebar/workspace-creation/base-ref-update/WorktreeBaseFallbackDialog'
import AccountSwitchDialog from './components/provider-accounts/account-switch/AccountSwitchDialog'
import { UnreadDockBadgeSync } from './attention/unread/UnreadDockBadgeSync'
import { supportsUnreadIconBadge } from './app-shell/platform/unread-icon-badge-support'
import { isWebClientLocation } from './app-shell/platform/web-client-location'
import { AppBackgroundServices } from './app-shell/AppBackgroundServices'
import { AppRootSurfaces } from './app-shell/AppRootSurfaces'
import { AppWorkspaceShell } from './app-shell/AppWorkspaceShell'
import { CollapsedSidebarHeaderWidthContext } from './app-shell/chrome/CollapsedSidebarHeaderSpacer'
import { WindowControls } from './app-shell/chrome/WindowControls'
import { TitleBarOverlaySync } from './app-shell/chrome/TitleBarOverlaySync'
import {
  MAC_TRAFFIC_LIGHTS_WIDTH,
  WINDOW_CONTROLS_HEIGHT,
  WINDOW_CONTROLS_WIDTH,
  hasCustomWindowControls,
  supportsLinuxTilingWindowMode
} from './app-shell/chrome/app-window-chrome'
import { useAppChromeLayout, type AppChromeLayout } from './app-shell/chrome/use-app-chrome-layout'
import { useWindowControlsOverlay } from './app-shell/chrome/use-window-controls-overlay'
import { useAppSessionPersistence } from './app-shell/storage/use-app-session-persistence'
import { useAppShellServices } from './app-shell/use-app-shell-services'
import { useAppStartupHydration } from './app-shell/startup/use-app-startup-hydration'
import { startNativeChatDraftLoad } from './components/native-chat/drafts/native-chat-draft-startup'
import { runWslMoveRendererStoreRewrites } from './lib/workspace/persistence/wsl-move-renderer-store-rewrites'
import { runWslDriveUncRendererStoreRewrites } from './lib/workspace/persistence/wsl-drive-unc-renderer-store-rewrites'
import { useDocumentAppearance } from './app-shell/appearance/use-document-appearance'
import {
  useFloatingWorkspacePanel,
  type FloatingWorkspacePanelState
} from './components/floating-terminal/workspace/use-floating-workspace-panel'
import { useGlobalKeybindings } from '@/app-shell/app-commands/use-global-keybindings'
import { PerforceFileChords } from './app-shell/use-perforce-file-chords'
import { useOnboardingAndFeatureTips } from './app-shell/startup/use-onboarding-and-feature-tips'
import { usePersistedUIWriter } from './app-shell/storage/use-persisted-ui-writer'
import { useRuntimeGraphSync } from './runtime/sync-runtime-graph/use-runtime-graph-sync'
import { useWindowVisibilityEffects } from './app-shell/chrome/use-window-visibility-effects'
import { SpaceWindowStatePublisher } from './components/workspace-space/SpaceWindowStatePublisher'
import { PlainSshTerminalPanels } from './components/plain-ssh-terminal/PlainSshTerminalPanels'
import { PluginShotReplayMount } from './components/plugins/view/PluginShotReplayMount'
import { AddToChatPointMenuHost } from './components/native-chat/selection-quotes/AddToChatPointMenuHost'
import { installActiveWorktreeRemovalSuccessor } from './lib/workspace/activation/active-worktree-removal-successor'
import { isManagedAuthBlocked } from '../../shared/orca-profiles/orca-managed-auth-gate'
import { ManagedSignInGateHost } from './components/orca-profiles/ManagedSignInGateHost'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { setRuntimeFileWriteGuard } from './runtime/files/mutations/runtime-file-mutation-client'
import { checkoutPerforceFileBeforeWrite } from './lib/perforce-checkout-before-write'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { LazyBackgroundService } from './app-shell/LazyBackgroundService'
import { recordRendererCrashBreadcrumb } from './diagnostics/crash-reporting/crash-breadcrumb-recorder'

// Both the desktop and the web entry load App, so every save in either one passes this guard.
setRuntimeFileWriteGuard(checkoutPerforceFileBeforeWrite)

const AppShellDeferredServices = lazy(() => import('./app-shell/AppShellDeferredServices'))
// Headless toast driver: its skill-freshness reads need not ship in the boot graph.
const SkillFreshnessNudge = lazy(() =>
  import('./components/skills/freshness/SkillFreshnessNudge').then((module) => ({
    default: module.SkillFreshnessNudge
  }))
)

// Local browser pages and the Space window have no event source on paired web clients.
const desktop = !isWebClientLocation()
const showsDockBadge = supportsUnreadIconBadge()

function AppGlobalKeybindings({
  layout,
  floatingWorkspace
}: {
  layout: AppChromeLayout
  floatingWorkspace: FloatingWorkspacePanelState
}): null {
  useGlobalKeybindings({ layout, floatingWorkspace })
  return null
}

function PersistedUIWriter(): null {
  usePersistedUIWriter()
  return null
}

function App(): React.JSX.Element {
  const layout = useAppChromeLayout()
  const tilingWindowMode = useAppStoreKey(
    'settings',
    (settings) => supportsLinuxTilingWindowMode && settings?.linuxTilingWindowMode === true
  )
  const managedAuthBlocked = useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) =>
      isManagedAuthBlocked(orcaProfileAuthStatus) ||
      (window.api.orcaProfiles?.initialManagedDevice === true && orcaProfileAuthStatus === null)
  )
  const nativeControls = useWindowControlsOverlay(layout.isFullScreen)
  // A native overlay was fixed at window creation; tiling's close-only chrome applies to frameless windows only.
  const tilingControls = tilingWindowMode && !nativeControls.active
  const windowControlsWidth = nativeControls.active
    ? `${nativeControls.trailing}px`
    : tilingControls
      ? '46px'
      : WINDOW_CONTROLS_WIDTH
  const leadingWindowControlsWidth = `${nativeControls.leading}px`
  const compactWorkspaceChrome = tilingControls && layout.workspaceChromeActive
  const windowControlsHeight = compactWorkspaceChrome
    ? 'var(--workspace-tab-row-height)'
    : WINDOW_CONTROLS_HEIGHT
  const frameTint = layout.leftSidebarStyle?.['--worktree-sidebar']
  const layoutStyle: React.CSSProperties & Record<`--${string}`, string> = {
    ...(compactWorkspaceChrome && { '--app-header-height': windowControlsHeight }),
    ...(frameTint && { '--shell-frame-tint': frameTint })
  }
  const floatingWorkspace = useFloatingWorkspacePanel()
  const onboardingGate = useOnboardingAndFeatureTips()

  useEffect(() => {
    recordRendererCrashBreadcrumb('renderer_app_mounted')
  }, [])
  useAppShellServices()
  // Load drafts before the startup chain so no failed step can skip them.
  useEffect(startNativeChatDraftLoad, [])
  // Committed WSL moves only: the list is empty otherwise, and always with the internal gate closed.
  useEffect(() => void runWslMoveRendererStoreRewrites(), [])
  // A Windows-drive conversion's own stores, after the restart that converted the project.
  useEffect(() => void runWslDriveUncRendererStoreRewrites(), [])
  useAppStartupHydration(onboardingGate.applyStartupOnboardingState)
  useAppSessionPersistence()
  useRuntimeGraphSync()
  useDocumentAppearance()
  useWindowVisibilityEffects()
  // App owns active-selection removal; the Space window only mirrors selection.
  useEffect(() => installActiveWorktreeRemovalSuccessor(), [])

  // Portaled sheets/dialogs live outside .app-layout and need root offsets to clear Windows/Linux controls.
  useLayoutEffect(() => {
    const root = document.documentElement.style
    root.setProperty('--window-controls-leading-width', leadingWindowControlsWidth)
    root.setProperty('--window-controls-height', windowControlsHeight)
    root.setProperty('--mac-traffic-lights-width', MAC_TRAFFIC_LIGHTS_WIDTH)
  }, [leadingWindowControlsWidth, windowControlsHeight])

  const { cancelReturnFocusFrame } = floatingWorkspace
  const setAppRootNode = useCallback(
    (node: HTMLDivElement | null): void => {
      // Cancel chrome cleanup work when the App root unmounts.
      if (!node) {
        cancelReturnFocusFrame()
      }
    },
    [cancelReturnFocusFrame]
  )

  return (
    <div
      ref={setAppRootNode}
      className="app-layout"
      data-main-settings={layout.activeView === 'settings' && isMainWindow() ? '' : undefined}
      data-landing={layout.showLanding || undefined}
      data-frame-tinted={frameTint ? '' : undefined}
      data-linux-tiling-window-mode={tilingWindowMode || undefined}
      style={layoutStyle}
    >
      {/* Inheriting every native button width change from the root restyles the entire workspace. */}
      {createPortal(
        <style>{`
          [data-window-controls-inset],
          .window-controls-titlebar-spacer,
          .right-sidebar-header-inset,
          .right-sidebar-header-side-inset {
            --window-controls-width: ${windowControlsWidth};
          }
        `}</style>,
        document.head
      )}
      <PersistedUIWriter />
      <LazyBackgroundService boundaryId="app.background.shell-deferred-services">
        <AppShellDeferredServices />
      </LazyBackgroundService>
      <TooltipProvider>
        {managedAuthBlocked ? (
          <ManagedSignInGateHost />
        ) : (
          <>
            <ConfirmationDialogProvider>
              {desktop && <BrowserPagePrompts />}
              <AddToChatPointMenuHost />
              <PerforceFileChords />
              <LinkRoutingPreferenceDialogProvider>
                <AppBackgroundServices />
                {showsDockBadge && (
                  <UnreadDockBadgeSync floatingTerminalOpen={floatingWorkspace.open} />
                )}
                {desktop && <SpaceWindowStatePublisher />}
                <CollapsedSidebarHeaderWidthContext.Provider
                  value={layout.collapsedSidebarHeaderWidth}
                >
                  <AppWorkspaceShell layout={layout} floatingWorkspace={floatingWorkspace} />
                </CollapsedSidebarHeaderWidthContext.Provider>
                {nativeControls.active && (
                  <TitleBarOverlaySync layout={layout} nativeControls={nativeControls} />
                )}
                <AppRootSurfaces
                  floatingWorkspace={floatingWorkspace}
                  onboardingGate={onboardingGate}
                />
                {desktop && <BrowserWebAuthnAccountDialog />}
                {desktop && <BrowserExtensionInstallDialog />}
              </LinkRoutingPreferenceDialogProvider>
            </ConfirmationDialogProvider>
            <PlainSshTerminalPanels />
            <PluginShotReplayMount />
            <PluginUpdateReviewHost />
          </>
        )}
        <MemberRefusalLine />
        {createPortal(
          <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />,
          document.body
        )}
      </TooltipProvider>
      {!managedAuthBlocked && (
        <>
          <LazyBackgroundService boundaryId="app.background.skill-freshness-nudge">
            <SkillFreshnessNudge />
          </LazyBackgroundService>
          {/* One account-link confirm at a time, over whatever screen the owner is on. */}
          <WorktreeBaseFallbackDialog />
          <BotFollowUpsChangeDialog />
          <AccountSwitchDialog agent="claude" />
          <AccountSwitchDialog agent="antigravity" />
          <PinnedTabCloseDialog />
          <RunningTerminalCloseDialog />
          {/* Mount last: key owners run in registration order, and the global handler must follow them. */}
          <AppGlobalKeybindings layout={layout} floatingWorkspace={floatingWorkspace} />
        </>
      )}
      {/* Electron drag hit-testing follows DOM order, ignoring z-index; render Linux controls last to keep them clickable. */}
      {hasCustomWindowControls && !nativeControls.active && (
        <WindowControls closeOnly={tilingWindowMode} />
      )}
    </div>
  )
}

export default App
