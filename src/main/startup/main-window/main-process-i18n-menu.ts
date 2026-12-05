import { app, BrowserWindow } from 'electron'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { setMainUiLanguage } from '../../i18n/main-i18n'
import {
  registerAppMenu,
  rebuildAppMenu,
  getNextDefaultOnAppearanceSettingValue
} from '../../menu/register-app-menu'
import { scheduleRebuildAppMenu } from '../../menu/app-menu-rebuild-scheduler'
import {
  canMoveWorkspaceToNewWindowFromFocused,
  executeMoveWorkspaceToNewWindowFromMenu,
  resolveLocalBotForWorkspaceRef,
  syncAppWindowMenuFocusState,
  type AppWindowMenuItemState,
  type AppWindowMenuState
} from '../../menu/app-menu-window'
import { isMoveTabToNewWindowEnabled } from '../../menu/move-tab-menu-enablement'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import {
  appWindows,
  focusedFullWindow,
  isFullTrustWindowSender,
  mainWindow,
  onAppWindowsChanged,
  type AppWindowEntry
} from '../../window/app-window-registry'
import {
  routeMenuZoomToFocusedWindow,
  sendToFocusedFullWindow,
  sendToSenderWindow
} from '../../window/app-window-routing'
import { appWindowList } from '../../window/window-list/app-window-list-coordinator'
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

let windowMenuRegistryWired = false
const focusListenersByWebContentsId = new Map<number, () => void>()

function canMoveFocusedWorkspaceToNewWindow(): boolean {
  const focusedFull = focusedFullWindow()
  return canMoveWorkspaceToNewWindowFromFocused({
    ownership: state.core.runtime?.windowOwnership,
    focusedWindowKey: focusedFull?.windowKey ?? null,
    focusedWindowKind: focusedFull?.kind ?? null
  })
}

function canMoveFocusedTabToNewWindow(): boolean {
  const ownership = state.core.runtime?.windowOwnership
  return isMoveTabToNewWindowEnabled(
    ownership ? (windowKey) => ownership.groups.tabWindowTabs(windowKey) : undefined,
    focusedFullWindow()?.windowKey ?? null
  )
}

function canMoveFocusedWindowBackToMain(): boolean {
  const ownership = state.core.runtime?.windowOwnership
  const focusedFull = focusedFullWindow()
  return (
    ownership !== undefined && focusedFull !== null && focusedFull.windowKey !== MAIN_WINDOW_KEY
  )
}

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

function buildWindowMenuState(): AppWindowMenuState {
  const ownership = state.core.runtime?.windowOwnership
  const canMoveWorkspaceToNewWindow = canMoveFocusedWorkspaceToNewWindow()
  const canMoveBackToMainWindow = canMoveFocusedWindowBackToMain()
  const canReopenClosedWindow = ownership?.hasLastClosedWindow() === true

  const listResult = ownership?.listWindows()
  const mainEntry = listResult?.windows.find((w) => w.windowKey === MAIN_WINDOW_KEY)
  const mainWindowFocused =
    mainEntry !== undefined ? mainEntry.focused : mainWindow()?.isFocused() === true

  const secondaryWindows: AppWindowMenuItemState[] = []
  if (listResult && ownership) {
    for (const win of listResult.windows) {
      if (win.windowKey === MAIN_WINDOW_KEY || !win.live) {
        continue
      }
      secondaryWindows.push({
        windowKey: win.windowKey,
        label: win.title,
        checked: win.focused,
        onFocus: () => {
          state.core.runtime?.windowOwnership.focusWindow(win.windowKey)
        }
      })
    }
  }
  for (const entry of appWindows()) {
    if (entry.trust !== 'companion') {
      continue
    }
    secondaryWindows.push({
      windowKey: entry.windowKey,
      label: entry.window.getTitle() || entry.kind,
      checked: entry.window.isFocused(),
      onFocus: () => {
        if (!entry.window.isDestroyed()) {
          safelyRevealWindow(entry.window)
        }
      }
    })
  }

  return {
    canMoveWorkspaceToNewWindow,
    onMoveWorkspaceToNewWindow: () => {
      // Resolve focused window and active workspace at click time so sidebar switches never act on a stale target.
      const currentFocused = focusedFullWindow()
      const sendToFocused = (channel: string, payload: unknown): void => {
        if (currentFocused && !currentFocused.window.isDestroyed()) {
          sendToSenderWindow(currentFocused.window.webContents, channel, payload)
        }
      }
      void executeMoveWorkspaceToNewWindowFromMenu({
        ownership: state.core.runtime?.windowOwnership,
        focusedWindowKey: currentFocused?.windowKey ?? null,
        focusedWindowKind: currentFocused?.kind ?? null,
        resolveBotForWorkspace: (ref) =>
          ref.hostId === LOCAL_EXECUTION_HOST_ID
            ? resolveLocalBotForWorkspaceRef(state.store?.getBots(), ref, folderWorkspaceKey)
            : null,
        onRemoteFolderWorkspace: (ref) =>
          sendToFocused('ownership:moveRemoteFolderToNewWindow', ref),
        sendMoveFailed: (notice) => sendToFocused('ownership:moveFailed', notice)
      })
    },
    canMoveTabToNewWindow: canMoveFocusedTabToNewWindow(),
    onMoveTabToNewWindow: () => {
      sendToFocusedFullWindow('ui:moveActiveTabToNewWindow')
    },
    canMoveBackToMainWindow,
    onMoveBackToMainWindow: () => {
      const currentOwnership = state.core.runtime?.windowOwnership
      const currentFocused = focusedFullWindow()
      if (!currentOwnership || !currentFocused || currentFocused.windowKey === MAIN_WINDOW_KEY) {
        return
      }
      void currentOwnership.release(currentFocused.windowKey)
    },
    canReopenClosedWindow,
    onReopenClosedWindow: () => {
      void state.core.runtime?.windowOwnership.reopenLastClosedWindow()
    },
    mainWindowFocused,
    onFocusMainWindow: () => {
      const currentOwnership = state.core.runtime?.windowOwnership
      if (currentOwnership) {
        void currentOwnership.focusWindowOrReopenMain(MAIN_WINDOW_KEY)
        return
      }
      const win = mainWindow()
      if (win && !win.isDestroyed()) {
        safelyRevealWindow(win)
      }
    },
    secondaryWindows
  }
}

export async function initializeMainProcessI18nAndMenu(): Promise<void> {
  const store = state.store
  if (!store) {
    throw new Error('Store must be initialized before menu')
  }
  await setMainUiLanguage(store.getSettings().uiLanguage)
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
      browserManager.toggleDevToolsOfFocusedPage(focused, window),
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
    onZoomIn: () => routeMenuZoomToFocusedWindow('in'),
    onZoomOut: () => routeMenuZoomToFocusedWindow('out'),
    onZoomReset: () => routeMenuZoomToFocusedWindow('reset'),
    onToggleLeftSidebar: () => sendToFocusedFullWindow('ui:toggleLeftSidebar'),
    onToggleRightSidebar: () => sendToFocusedFullWindow('ui:toggleRightSidebar'),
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
      const focusedKey = focusedFullWindow()?.windowKey
      const focusedStatusBar = focusedKey
        ? appWindowList.getWindowUI(focusedKey)?.statusBarVisible
        : undefined
      return {
        showTasksButton: settings.showTasksButton !== false,
        showAutomationsButton: settings.showAutomationsButton !== false,
        showMobileButton: settings.showMobileButton === true,
        showTitlebarAppName: settings.showTitlebarAppName !== false,
        statusBarVisible: (focusedStatusBar ?? store.getUI().statusBarVisible) !== false
      }
    },
    getWindowMenuState: buildWindowMenuState,
    getKeybindings: () => state.core.keybindings?.getOverrides()
  })
}
