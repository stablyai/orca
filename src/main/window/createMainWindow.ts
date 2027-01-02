import { app, BrowserWindow, globalShortcut, nativeTheme, powerMonitor, screen } from 'electron'
import { release } from 'node:os'
import { pathToFileURL } from 'node:url'
import { desktopPreloadPath, desktopRendererHtmlPath } from './desktop-bundle-paths'
import { installRendererHangStackPolicy } from '../hang-watchdog/renderer-hang-stack-policy'
import { getAppIconPath } from './desktop-integration/app-icon'
import { getLoadedBrowserHub, whenBrowserHubLoaded } from '../browser/hub/browser-hub-loader'
import { flushStartedBrowserSessionCookiesBeforeExit } from '../browser/loaded-browser-singletons'
import { resolveWindowMaterial } from '#shared/app-lifecycle/windows/window-material'
import { dictationShortcutMode } from '#shared/speech/dictation/dictation-shortcut-mode'
import { fullWindowChromeOptions, fullWindowPreloadArguments } from './full-window-options'
import { rememberWindowMaterial } from './presentation/window-material-suppression'
import { usesNativeTitleBarOverlay } from './presentation/window-title-bar-overlay'
import { markSystemSessionEnding } from '../crash-reporting/process-exits/expected-teardown-state'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { focusedWindow, hasFullTrustWindow, registerAppWindow } from './app-window-registry'
import { appWindowList } from './window-list/app-window-list-coordinator'
import { flushUnsavedCloudSessions } from '../orca-profiles/cloud-session/profile-cloud-session-owner'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { closeDashboardPopout } from './dashboard-popout-window'
import { closeWorkspaceSpaceWindow } from './workspace-space-window'
import { installContextMenuWindowActivation } from './activation/context-menu-window-activation'
import { installMainWindowCloseLifecycle } from './main-window/main-window-close-lifecycle'
import type {
  CreateMainWindowOptions,
  MainWindowLoadObserver
} from './main-window/main-window-contracts'
import { mainWindowLoadErrorCode } from './renderer-recovery/main-window-load-error-code'
import { installMainWindowFocusLifecycle } from './main-window/main-window-focus-lifecycle'
import {
  isAnyShortcutRecorderFocused,
  onAnyShortcutRecorderFocusChange
} from './renderer-focus-mirror'
import { installMainWindowShortcutRouting } from './main-window/main-window-shortcut-routing'
import {
  createGlobalDictationShortcutController,
  resolveGlobalDictationAccelerator
} from '../speech/global-dictation-shortcut'
import { installMainWindowSwipeNavigation } from './main-window/main-window-swipe-navigation'
import { installMainWindowStateLifecycle } from './main-window/main-window-state-lifecycle'
import { installMainWindowActivityRelay } from './main-window/main-window-activity'
import { stopHiddenWindowFramePumpOnShow } from './visibility/hidden-window-frame-pump'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { shouldPumpHiddenWindowFrames } from '#shared/app-lifecycle/windows/hidden-window-frame-pump'
import {
  forceRepaint,
  installMacosVisibilityRepaint,
  installTitleBarOverlaySync,
  MIN_HEIGHT,
  MIN_WIDTH
} from './main-window/main-window-visual-lifecycle'
import { installMainWindowWebviewSecurity } from './security/main-window-webview-security'
import { installWebviewHtmlFullscreenEscape } from './presentation/webview-html-fullscreen-escape'
import { rectHasVisibleAreaOnAnyDisplay } from './presentation/window-bounds-validation'
import { installWindowsPathRegistryChangeListener } from '../pty/environment/windows-path-registry-change'
import { recordAgentSessionRuntimeEnd } from '../runtime/agent-session/records/agent-session-runtime-end-record'
import { installNativeUnloadCoordinator } from './renderer-relays/native-unload-coordinator'
import { ELECTRON_EMITTER_MAX_LISTENERS_PER_EVENT } from './electron-emitter-listener-budget'
import { setUnreadDockBadgeCount } from '../dock/unread-badge'

export function loadMainWindow(mainWindow: BrowserWindow, observer?: MainWindowLoadObserver): void {
  installRendererHangStackPolicy(
    mainWindow.webContents,
    !app.isPackaged && process.env.ELECTRON_RENDERER_URL
      ? process.env.ELECTRON_RENDERER_URL
      : pathToFileURL(desktopRendererHtmlPath('index.html')).href
  )
  const load =
    !app.isPackaged && process.env.ELECTRON_RENDERER_URL
      ? mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
      : mainWindow.loadFile(desktopRendererHtmlPath('index.html'))
  // Observe each load promise so failures cannot leave recovery waiting silently.
  load.then(
    () => observer?.onLoaded?.(),
    (cause: unknown) => {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      const errorCode = mainWindowLoadErrorCode(error)
      // Keep durable diagnostics path-free and exclude shutdown/navigation aborts.
      if (!mainWindow.isDestroyed() && errorCode !== 'ERR_ABORTED') {
        recordDurableCrashBreadcrumb('main_window_load_failed', { errorCode })
      }
      console.error('[window] Main window load failed', error)
      observer?.onError?.(error)
    }
  )
}

export function createMainWindow(
  nativeSettings: NativeSettingsProjection | null,
  opts?: CreateMainWindowOptions
): BrowserWindow {
  const rawSavedBounds = nativeSettings?.getUI().windowBounds
  // Reject tiny/off-screen saved bounds so the titlebar stays reachable after display changes.
  const savedBounds =
    rawSavedBounds &&
    rawSavedBounds.width > MIN_WIDTH &&
    rawSavedBounds.height > MIN_HEIGHT &&
    rectHasVisibleAreaOnAnyDisplay(rawSavedBounds, MIN_WIDTH / 2, MIN_HEIGHT / 2)
      ? rawSavedBounds
      : undefined
  if (rawSavedBounds && !savedBounds) {
    console.warn(
      '[window] Discarding persisted windowBounds and falling back to defaultBounds:',
      rawSavedBounds
    )
  }
  const savedMaximized = nativeSettings?.getUI().windowMaximized ?? false
  const savedFullScreen = nativeSettings?.getUI().windowFullScreen ?? false
  // Fill the primary work area on first launch; later launches honor saved bounds.
  const defaultBounds = (() => {
    try {
      const { width, height } = screen.getPrimaryDisplay().workAreaSize
      return { width, height }
    } catch {
      return { width: 1200, height: 800 }
    }
  })()

  const settings = nativeSettings?.getSettings()
  // Frame style is fixed at creation; toggling tiling mode takes effect on the next window.
  const linuxTilingWindowMode = settings?.linuxTilingWindowMode === true
  const cancelDictationForwarding = whenBrowserHubLoaded(({ browserManager }) =>
    browserManager.setDictationShortcutForwardingPredicate(() => {
      const voice = nativeSettings?.getSettings().voice
      // Chromium drops a page's key releases after a press cancelled here, so Hold can't see its release; the page keeps the key then.
      return voice?.enabled === true && voice.dictationMode !== 'hold'
    })
  )
  const windowMaterial = resolveWindowMaterial(
    settings,
    { platform: process.platform, osRelease: release() },
    nativeTheme.prefersReducedTransparency
  )

  const pumpHiddenFrames = shouldPumpHiddenWindowFrames(process.env, process.platform)
  const hasNativeTitleBarOverlay = usesNativeTitleBarOverlay(
    process.platform,
    linuxTilingWindowMode
  )
  const initiallyShown = false
  const mainWindow = new BrowserWindow({
    width: savedBounds?.width ?? defaultBounds.width,
    height: savedBounds?.height ?? defaultBounds.height,
    ...(savedBounds ? { x: savedBounds.x, y: savedBounds.y } : {}),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: opts?.title ?? 'Orca',
    show: initiallyShown,
    // Save menu-bar space on Windows/Linux; Alt reveals it and macOS uses the system menu.
    autoHideMenuBar: true,
    ...fullWindowChromeOptions(
      windowMaterial,
      nativeTheme.shouldUseDarkColors ? '#0a0a0a' : '#ffffff',
      nativeTheme.shouldUseDarkColors,
      linuxTilingWindowMode
    ),
    icon: getAppIconPath(settings?.appIcon),
    webPreferences: {
      preload: desktopPreloadPath(),
      sandbox: true,
      webviewTag: true,
      // Keep zoom per window so full windows sharing the main session never couple via HostZoomMap.
      zoomMode: 'isolated',
      additionalArguments: fullWindowPreloadArguments(
        MAIN_WINDOW_KEY,
        'main',
        windowMaterial,
        pumpHiddenFrames,
        hasNativeTitleBarOverlay
      )
    }
  })
  rememberWindowMaterial(mainWindow, windowMaterial)
  if (hasNativeTitleBarOverlay) {
    installTitleBarOverlaySync(mainWindow)
  }
  mainWindow.setMaxListeners(ELECTRON_EMITTER_MAX_LISTENERS_PER_EVENT)
  mainWindow.webContents.setMaxListeners(ELECTRON_EMITTER_MAX_LISTENERS_PER_EVENT)
  const rendererWebContentsId = mainWindow.webContents.id
  installWindowsPathRegistryChangeListener(mainWindow)
  // Privileged IPC trusts only registered full-window renderers, never embedded guests.
  // Main still restores its own bounds from legacy ui.windowBounds for downgrade safety; its window-list entry tracks display/fullscreen for the macOS fullscreen cap.
  registerAppWindow(mainWindow, { kind: 'main', restore: 'window-list' })

  // query-session-end can be canceled, so only pause resume retirement briefly here; session-end latches crash suppression and flushes.
  if (process.platform === 'win32') {
    mainWindow.on('query-session-end', () => {
      agentHookServer.noteSystemSessionQueryEnding()
    })
    mainWindow.on('session-end', (event) => {
      markSystemSessionEnding()
      opts?.onSystemSessionEnding?.()
      // Record positive OS shutdown evidence; task-kill and shutdown tree deaths otherwise look identical.
      recordDurableCrashBreadcrumb(
        'system_session_end',
        {
          reasons: Array.isArray(event?.reasons)
            ? event.reasons.filter((reason) => typeof reason === 'string').join(',')
            : ''
        },
        undefined,
        undefined,
        'sync'
      )
      agentHookServer.flushStatusPersistSync()
      flushUnsavedCloudSessions()
      // Windows emits no before-quit or will-quit for an OS shutdown or logoff, so flush open windows here.
      appWindowList.freezeAndFlushForQuit()
      opts?.onSessionEnd?.()
      void flushStartedBrowserSessionCookiesBeforeExit().catch(() => {})
      // Windows emits no will-quit for an OS shutdown or logoff, so its teardown never records it.
      recordAgentSessionRuntimeEnd('quit')
    })
  }

  if (process.platform === 'darwin') {
    // Keep hidden-window throttling; native sizing/frame invalidation recovers wake without an active viewport.
    mainWindow.webContents.setBackgroundThrottling(true)
    installMacosVisibilityRepaint(mainWindow)
    installMainWindowSwipeNavigation(mainWindow)
  }

  // The global resume broadcast notifies renderers. This listener repairs the native window.
  const onSystemResume = (): void => {
    if (mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed?.() === true) {
      return
    }
    forceRepaint(mainWindow)
    // Give a suspended recovery load its full budget on wake.
    focus.notifySystemResume()
  }

  const state = installMainWindowStateLifecycle({
    mainWindow,
    revealOnDidFinishLoad: opts?.revealOnDidFinishLoad === true,
    revealInBackground: opts?.revealInBackground,
    savedMaximized,
    savedFullScreen,
    nativeSettings
  })
  installMainWindowWebviewSecurity(mainWindow)
  installWebviewHtmlFullscreenEscape(mainWindow)
  installContextMenuWindowActivation(mainWindow)
  installNativeUnloadCoordinator(mainWindow, opts?.onBeforeReload)
  const activity = installMainWindowActivityRelay(mainWindow, initiallyShown)
  if (pumpHiddenFrames) {
    stopHiddenWindowFramePumpOnShow(mainWindow)
  }
  const focus = installMainWindowFocusLifecycle({
    isWindowClosing: state.isWindowClosing,
    mainWindow,
    opts,
    reloadMainWindow: (observer) => loadMainWindow(mainWindow, observer),
    rendererWebContentsId
  })
  // Register after focus is initialized because the resume callback uses it.
  powerMonitor.on('resume', onSystemResume)
  installMainWindowShortcutRouting({ focus, mainWindow, opts, nativeSettings })
  const globalDictationShortcut = createGlobalDictationShortcutController({
    globalShortcut,
    onTrigger: () => {
      const target = focusedWindow()
      if (target?.trust === 'full') {
        if (!target.window.isDestroyed() && target.window.webContents.isDestroyed?.() !== true) {
          target.window.webContents.send('ui:dictationKeyDown')
        }
        return
      }
      if (mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed?.() === true) {
        return
      }
      mainWindow.webContents.send('ui:dictationKeyDown')
    }
  })
  const syncGlobalDictationShortcut = (): void => {
    const voice = nativeSettings?.getSettings().voice
    globalDictationShortcut.sync({
      enabled:
        voice?.enabled === true &&
        dictationShortcutMode(voice) === 'toggle' &&
        !isAnyShortcutRecorderFocused(),
      accelerator: resolveGlobalDictationAccelerator(
        opts?.getKeybindings?.()?.['voice.dictation'],
        process.platform
      )
    })
  }
  syncGlobalDictationShortcut()
  const unsubscribeGlobalDictationSettings = nativeSettings?.onSettingsChanged((updates) => {
    if ('voice' in updates) {
      syncGlobalDictationShortcut()
    }
  })
  const unsubscribeGlobalDictationRecorder = onAnyShortcutRecorderFocusChange(() => {
    syncGlobalDictationShortcut()
  })
  const closeLifecycle = installMainWindowCloseLifecycle({
    focus,
    mainWindow,
    opts,
    rendererWebContentsId,
    state,
    nativeSettings
  })

  mainWindow.on('closed', () => {
    // Only clear app-wide badge and dictation forwarding when no other full window remains open.
    if (!hasFullTrustWindow()) {
      setUnreadDockBadgeCount(0)
      cancelDictationForwarding()
      getLoadedBrowserHub()?.browserManager.setDictationShortcutForwardingPredicate(null)
    }
    closeDashboardPopout()
    closeWorkspaceSpaceWindow()
    state.clearInitialRevealFallbackTimer()
    unsubscribeGlobalDictationSettings?.()
    unsubscribeGlobalDictationRecorder()
    globalDictationShortcut.dispose()
    closeLifecycle.dispose()
    activity.dispose()
    focus.dispose()
    powerMonitor.removeListener('resume', onSystemResume)
    state.dispose()
  })

  if (!opts?.deferLoad) {
    loadMainWindow(mainWindow)
  }

  return mainWindow
}
