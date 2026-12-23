import { app, BrowserWindow } from 'electron'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { openAppWindow } from '../../window/app-window-factory'
import { createGpuAccelerationAboutPanelOptions } from '../../menu/gpu-acceleration-about-panel'
import { translateMain, setMainUiLanguage } from '../../i18n/main-i18n'
import {
  registerAppMenu,
  rebuildAppMenu,
  getNextDefaultOnAppearanceSettingValue
} from '../../menu/register-app-menu'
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
  canMoveFocusedWorkspaceToNewWindow
} from './main-window-menu-state'
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import { getLoadedBrowserHub } from '../../browser/hub/browser-hub-loader'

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
    canMoveBackToMainWindow: canMoveFocusedWindowBackToMain()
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
    onOpenAbout: () => {
      const panel = createGpuAccelerationAboutPanelOptions({
        appName: app.name,
        appVersion: app.getVersion(),
        platform: process.platform,
        gpuFallbackActive: state.gpuFallbackActiveThisLaunch,
        gpuFeatureStatus: state.gpuFeatureStatus
      })
      openAppWindow({
        kind: 'about',
        html: 'popout.html',
        query: {
          name: app.name,
          version: app.getVersion(),
          gpu: panel.credits ?? panel.copyright ?? ''
        },
        partition: 'orca-about',
        restore: 'none',
        title: () => translateMain('menu.about', 'About Orca'),
        size: { width: 360, height: 300, minWidth: 280, minHeight: 240 },
        nativeSettings: state.nativeSettings,
        getKeybindings: () => state.core.keybindings?.getOverrides()
      })
    },
    onOpenSettings: openSettingsFromSystemMenu,
    onOpenWorktreePalette: (targetWindow) =>
      sendOpenWorktreePalette(targetWindow instanceof BrowserWindow ? targetWindow : null),
    toggleFocusedPageDevTools: (focused, window) =>
      getLoadedBrowserHub()?.browserManager.toggleDevToolsOfFocusedPage(focused, window) ?? false,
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
    onToggleAppearance: (key) => {
      if (key === 'statusBarVisible') {
        // Renderer owns this persisted UI-state toggle; forward it rather than write settings.
        sendToFocusedFullWindow('ui:toggleStatusBar')
        return
      }
      if (!store) {
        return
      }
      const current = store.getSettings()
      // Missing default-on values must toggle from visible to hidden; the Mobile item is default-off.
      const next =
        key === 'showMobileButton'
          ? current.showMobileButton !== true
          : getNextDefaultOnAppearanceSettingValue(current[key])
      store.updateSettings({ [key]: next }, { notifyListeners: true })
      rebuildAppMenu()
    },
    getAppearanceState: () => {
      const settings = settingsSource.getSettings()
      const ui = settingsSource.getUI()
      return {
        showTasksButton: settings.showTasksButton !== false,
        showAutomationsButton: settings.showAutomationsButton !== false,
        showMobileButton: settings.showMobileButton === true,
        showTitlebarAppName: settings.showTitlebarAppName !== false,
        statusBarVisible: isFocusedWindowStatusBarVisible(ui.statusBarVisible !== false)
      }
    },
    getWindowMenuState: buildWindowMenuState,
    getKeybindings: () => state.core.keybindings?.getOverrides()
  })
}
