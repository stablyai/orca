import { app, BrowserWindow } from 'electron'
import { setMainUiLanguage } from '../../i18n/main-i18n'
import {
  registerAppMenu,
  rebuildAppMenu,
  getNextDefaultOnAppearanceSettingValue
} from '../../menu/register-app-menu'
import { isFullTrustWindowSender } from '../../window/app-window-registry'
import {
  routeMenuZoomToFocusedWindow,
  sendToFocusedFullWindow
} from '../../window/app-window-routing'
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
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import { browserManager } from '../../browser/guest-lifecycle/manager/browser-manager'

export async function initializeMainProcessI18nAndMenu(): Promise<void> {
  const store = state.store
  if (!store) {
    throw new Error('Store must be initialized before menu')
  }
  await setMainUiLanguage(store.getSettings().uiLanguage)
  logStartupMilestone('i18n-ready')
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
    toggleFocusedPageDevTools: (focused) => browserManager.toggleDevToolsOfFocusedPage(focused),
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
      const settings = store.getSettings()
      const ui = store.getUI()
      return {
        showTasksButton: settings.showTasksButton !== false,
        showAutomationsButton: settings.showAutomationsButton !== false,
        showMobileButton: settings.showMobileButton === true,
        showTitlebarAppName: settings.showTitlebarAppName !== false,
        statusBarVisible: ui.statusBarVisible !== false
      }
    },
    getKeybindings: () => state.core.keybindings?.getOverrides()
  })
}
