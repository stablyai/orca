import { app, BrowserWindow } from 'electron'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { setMainUiLanguage } from '../../i18n/main-i18n'
import { registerAppMenu, rebuildAppMenu } from '../../menu/register-app-menu'
import { isAppearanceSettingVisible } from '#shared/settings/appearance-menu'
import { toggleAppearanceSetting } from '../../persistence/applying-settings/toggle-appearance-setting'
import { createBackendDesktopCoreCalls } from '../../ipc/runtime-client/backend-core-calls'
import { scheduleRebuildAppMenu } from '../../menu/app-menu-rebuild-scheduler'
import { syncAppWindowMenuFocusState } from '../../menu/app-menu-window'
import {
  appWindows,
  isFullTrustWindowSender,
  onAppWindowsChanged,
  type AppWindowEntry
} from '../../window/app-window-registry'
import {
  routeMenuZoomToFocusedWindow,
  sendToFocusedFullWindow
} from '../../window/app-window-routing'
import { isFocusedWindowStatusBarVisible } from '../../window/window-list/window-status-bar-visibility'
import { recordCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import { mainProcessState as state } from '../main-process-state'
import {
  getAppMenuQuitHandlers,
  openSettingsFromSystemMenu,
  runUserInitiatedUpdateCheck,
  sendOpenCrashReport,
  sendOpenFeatureTour,
  sendOpenSetupGuide,
  sendOpenWorktreePalette
} from './main-window-actions'
import {
  buildWindowMenuState,
  canMoveFocusedTabToNewWindow,
  canMoveFocusedWindowBackToMain,
  focusedWindowMovesBackOnlyToMain,
  canMoveFocusedWorkspaceToNewWindow
} from './main-window-menu-state'
import { logStartupMilestone } from '../../diagnostics/startup-diagnostics'
import { getLoadedBrowserHub } from '../../browser/hub/browser-hub-loader'
import {
  setMacNotchFullScreenEnabled,
  toggleWindowFullScreen
} from '../../window/presentation/mac-notch-fullscreen'

let windowMenuRegistryWired = false
const focusListenersByWebContentsId = new Map<number, () => void>()

function syncWindowMenuFocusInPlace(): void {
  const windows = appWindows()
  const focusedEntry = windows.find(
    (entry) => !entry.window.isDestroyed() && entry.window.isFocused()
  )
  const keys = [MAIN_WINDOW_KEY]
  for (const entry of windows) {
    if (entry.windowKey !== MAIN_WINDOW_KEY) {
      keys.push(entry.windowKey)
    }
  }
  syncAppWindowMenuFocusState({
    focusedWindowKey: focusedEntry?.windowKey ?? null,
    allWindowKeys: keys,
    canMoveWorkspaceToNewWindow: canMoveFocusedWorkspaceToNewWindow(),
    canMoveTabToNewWindow: canMoveFocusedTabToNewWindow(),
    canMoveBackToMainWindow: canMoveFocusedWindowBackToMain(),
    moveBackLandsOnlyInMain: focusedWindowMovesBackOnlyToMain()
  })
}

function attachWindowMenuFocusListeners(entry: AppWindowEntry): void {
  if (focusListenersByWebContentsId.has(entry.webContentsId)) {
    return
  }
  const onFocusOrBlur = (): void => {
    syncWindowMenuFocusInPlace()
  }
  entry.window.on('focus', onFocusOrBlur)
  entry.window.on('blur', onFocusOrBlur)
  focusListenersByWebContentsId.set(entry.webContentsId, () => {
    if (!entry.window.isDestroyed()) {
      entry.window.off('focus', onFocusOrBlur)
      entry.window.off('blur', onFocusOrBlur)
    }
  })
}

function wireWindowMenuRegistrySync(): void {
  if (windowMenuRegistryWired) {
    return
  }
  windowMenuRegistryWired = true
  for (const entry of appWindows()) {
    attachWindowMenuFocusListeners(entry)
  }
  onAppWindowsChanged((event) => {
    if (event.type === 'registered') {
      attachWindowMenuFocusListeners(event.entry)
    } else {
      focusListenersByWebContentsId.get(event.entry.webContentsId)?.()
      focusListenersByWebContentsId.delete(event.entry.webContentsId)
    }
    scheduleRebuildAppMenu()
  })
}

export async function initializeMainProcessI18nAndMenu(): Promise<void> {
  const store = state.store
  const settingsSource = store ?? state.nativeSettings
  if (!settingsSource) {
    throw new Error('Store must be initialized before menu')
  }
  await setMainUiLanguage(settingsSource.getSettings().uiLanguage)
  setMacNotchFullScreenEnabled(settingsSource.getSettings().macosNotchFullScreen === true)
  logStartupMilestone('i18n-ready')
  wireWindowMenuRegistrySync()
  registerAppMenu({
    appMenuLabel: state.devInstanceIdentity?.name ?? app.name,
    ...getAppMenuQuitHandlers(),
    onCheckForUpdates: (options) => {
      runUserInitiatedUpdateCheck(options)
    },
    onBeforeReload: ({ ignoreCache, webContentsId }) => {
      if (isFullTrustWindowSender({ id: webContentsId, isDestroyed: () => false })) {
        state.expectedRendererReload.mark(webContentsId)
      }
      recordCrashBreadcrumb('manual_reload_requested', { ignoreCache })
    },
    onOpenSettings: openSettingsFromSystemMenu,
    onOpenWorktreePalette: (targetWindow) =>
      sendOpenWorktreePalette(targetWindow instanceof BrowserWindow ? targetWindow : null),
    toggleFocusedPageDevTools: (focused, window) =>
      getLoadedBrowserHub()?.browserManager.devTools.toggleForFocusedPage(focused, window) ?? false,
    onOpenSetupGuide: (targetWindow) => {
      recordCrashBreadcrumb('setup_guide_opened')
      sendOpenSetupGuide(targetWindow instanceof BrowserWindow ? targetWindow : null)
    },
    onOpenCrashReport: (targetWindow) => {
      recordCrashBreadcrumb('crash_report_opened')
      sendOpenCrashReport(targetWindow instanceof BrowserWindow ? targetWindow : null)
    },
    onOpenFeatureTour: (targetWindow) => {
      recordCrashBreadcrumb('feature_tour_opened')
      // Route to the invoking renderer so hidden tests/multiple windows do not depend on global focus.
      sendOpenFeatureTour(targetWindow instanceof BrowserWindow ? targetWindow : null)
    },
    // Route menu zoom to whichever app window has focus (companion directly, full via renderer).
    onZoomIn: () => {
      routeMenuZoomToFocusedWindow('in')
    },
    onZoomOut: () => {
      routeMenuZoomToFocusedWindow('out')
    },
    onZoomReset: () => {
      routeMenuZoomToFocusedWindow('reset')
    },
    onToggleLeftSidebar: () => {
      sendToFocusedFullWindow('ui:toggleLeftSidebar')
    },
    onToggleRightSidebar: () => {
      sendToFocusedFullWindow('ui:toggleRightSidebar')
    },
    isMacNotchFullScreenEnabled: () => settingsSource.getSettings().macosNotchFullScreen === true,
    onToggleFullScreen: (targetWindow) => {
      const win =
        targetWindow instanceof BrowserWindow ? targetWindow : BrowserWindow.getFocusedWindow()
      if (win && !win.isDestroyed()) {
        toggleWindowFullScreen(win, settingsSource.getSettings().macosNotchFullScreen === true)
      }
    },
    onToggleAppearance: (key) => {
      if (key === 'statusBarVisible') {
        // Renderer owns this persisted UI-state toggle; forward it rather than write settings.
        sendToFocusedFullWindow('ui:toggleStatusBar')
        return
      }
      if (!store) {
        void createBackendDesktopCoreCalls(state.backend)
          .toggleAppearance(key)
          .catch((error: unknown) => {
            rebuildAppMenu()
            console.warn('[menu] Failed to toggle appearance setting:', error)
          })
        return
      }
      toggleAppearanceSetting(store, key)
      rebuildAppMenu()
    },
    getAppearanceState: () => {
      const settings = settingsSource.getSettings()
      const ui = settingsSource.getUI()
      return {
        showTasksButton: isAppearanceSettingVisible(settings, 'showTasksButton'),
        showAutomationsButton: isAppearanceSettingVisible(settings, 'showAutomationsButton'),
        showMobileButton: isAppearanceSettingVisible(settings, 'showMobileButton'),
        showTitlebarAppName: isAppearanceSettingVisible(settings, 'showTitlebarAppName'),
        statusBarVisible: isFocusedWindowStatusBarVisible(ui.statusBarVisible !== false)
      }
    },
    getWindowMenuState: buildWindowMenuState,
    getKeybindings: () => state.core.keybindings?.getOverrides()
  })
}
