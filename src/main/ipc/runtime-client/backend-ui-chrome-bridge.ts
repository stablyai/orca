import { ipcMain, nativeTheme } from 'electron'
import { resolveNativeChatAppearanceSettings } from '../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  hasSharedPersistedUIChange,
  overlayWindowChromeUIState,
  partitionSecondaryUIUpdates,
  snapshotWindowChromeUIState,
  type WindowChromeUIState
} from '../../../shared/ui-chrome/window-chrome-ui-state'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { getLoadedBrowserHub } from '../../browser/hub/browser-hub-loader'
import { getLoadedBrowserSessionRegistry } from '../../browser/loaded-browser-singletons'
import { applyBrowserSessionProxies } from '../../browser/sessions/proxy/browser-session-proxy'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import type { MainThreadHangWatchdogHandle } from '../../hang-watchdog/main-thread-hang-watchdog'
import { setMainUiLanguage } from '../../i18n/main-i18n'
import { scheduleRebuildAppMenu } from '../../menu/app-menu-rebuild-scheduler'
import { rebuildAppMenu } from '../../menu/register-app-menu'
import { applyElectronProxySettings } from '../../network/proxy-settings'
import { followNativeSettingChanges } from '../../startup/native-setting-subscriptions'
import { rebuildSystemTrayMenu } from '../../tray/system-tray'
import { applyProxyToElectronUpdaterSession } from '../../updater/lifecycle/electron-updater-proxy-session'
import {
  fullAppWindows,
  windowOfSender,
  type AppWindowKind
} from '../../window/app-window-registry'
import { sendToMainWindow, sendToSenderWindow } from '../../window/app-window-routing'
import { appWindowList } from '../../window/window-list/app-window-list-coordinator'
import type { SecondaryWindowUIStore } from '../ui'
import type { BackendCoreIpcForwarder } from './backend-core-ipc-forwarding'
import { setDesktopUiStateChangedHandler } from './backend-desktop-host-actions'

const APPEARANCE_MENU_KEYS: readonly (keyof GlobalSettings)[] = [
  'showTasksButton',
  'showAutomationsButton',
  'showMobileButton',
  'showTitlebarAppName'
]

function resolveSecondaryBaseChrome(
  nativeSettings: NativeSettingsProjection,
  sharedUI: PersistedUIState,
  kind: AppWindowKind
): WindowChromeUIState {
  const base: WindowChromeUIState = {
    ...snapshotWindowChromeUIState(sharedUI),
    nativeChatFontSize: resolveNativeChatAppearanceSettings(
      nativeSettings.getSettings().nativeChatAppearance
    ).fontSize
  }
  return kind === 'tab' ? { ...base, sidebarOpen: false, rightSidebarOpen: false } : base
}

/** Overlays main-owned secondary-window chrome onto backend-relayed `ui:get`/`ui:set`/`ui:stateChanged`. */
export function registerBackendUiChromeBridge(options: {
  coreIpcForwarder: Pick<BackendCoreIpcForwarder, 'invoke'>
  nativeSettings: NativeSettingsProjection
  windowUIStore?: SecondaryWindowUIStore
}): () => void {
  const { coreIpcForwarder, nativeSettings } = options
  const windowUIStore = options.windowUIStore ?? appWindowList.ui
  let lastSharedUI: PersistedUIState | null = null
  const syncSharedUI = (ui: PersistedUIState): void => {
    lastSharedUI = ui
    void nativeSettings.requestCoreWrite({ kind: 'ui', updates: ui })
  }
  const seedSecondary = (windowKey: string, sharedUI: PersistedUIState, kind: AppWindowKind) =>
    windowUIStore.seed(windowKey, resolveSecondaryBaseChrome(nativeSettings, sharedUI, kind))

  setDesktopUiStateChangedHandler((rawUI) => {
    if (!rawUI || typeof rawUI !== 'object') {
      return
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Backend broadcasts PersistedUIState on ui:stateChanged.
    const ui = rawUI as PersistedUIState
    const prev = lastSharedUI
    syncSharedUI(ui)
    sendToMainWindow('ui:stateChanged', ui)
    if (prev && !hasSharedPersistedUIChange(prev, ui)) {
      return
    }
    for (const entry of fullAppWindows()) {
      if (entry.windowKey === MAIN_WINDOW_KEY || entry.window.isDestroyed()) {
        continue
      }
      const windowUI =
        windowUIStore.get(entry.windowKey) ?? seedSecondary(entry.windowKey, prev ?? ui, entry.kind)
      sendToSenderWindow(
        entry.window.webContents,
        'ui:stateChanged',
        overlayWindowChromeUIState(ui, windowUI)
      )
    }
  })

  ipcMain.removeHandler('ui:get')
  ipcMain.handle('ui:get', async (event) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Backend ui:get returns PersistedUIState.
    const sharedUI = (await coreIpcForwarder.invoke('ui:get', event, [])) as PersistedUIState
    syncSharedUI(sharedUI)
    const senderWindow = windowOfSender(event.sender)
    return senderWindow && senderWindow.windowKey !== MAIN_WINDOW_KEY
      ? overlayWindowChromeUIState(
          sharedUI,
          seedSecondary(senderWindow.windowKey, sharedUI, senderWindow.kind)
        )
      : sharedUI
  })

  ipcMain.removeHandler('ui:set')
  ipcMain.handle('ui:set', async (event, args: Partial<PersistedUIState>) => {
    const senderWindow = windowOfSender(event.sender)
    if (!senderWindow || senderWindow.windowKey === MAIN_WINDOW_KEY) {
      await coreIpcForwarder.invoke('ui:set', event, [args])
      return
    }
    const { perWindow, shared } = partitionSecondaryUIUpdates(args)
    if (Object.keys(perWindow).length > 0) {
      if (!windowUIStore.get(senderWindow.windowKey)) {
        const baseShared =
          lastSharedUI ??
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Backend ui:get returns PersistedUIState.
          ((await coreIpcForwarder.invoke('ui:get', event, [])) as PersistedUIState)
        syncSharedUI(baseShared)
        seedSecondary(senderWindow.windowKey, baseShared, senderWindow.kind)
      }
      windowUIStore.update(senderWindow.windowKey, perWindow)
      if ('statusBarVisible' in perWindow) {
        scheduleRebuildAppMenu()
      }
      if ('uiZoomLevel' in perWindow) {
        getLoadedBrowserHub()?.browserSiteDisplayController.reapplyZoom(senderWindow.webContentsId)
      }
    }
    if (Object.keys(shared).length > 0) {
      await coreIpcForwarder.invoke('ui:set', event, [shared])
    }
  })

  return () => {
    setDesktopUiStateChangedHandler(null)
    ipcMain.removeHandler('ui:get')
    ipcMain.removeHandler('ui:set')
  }
}

/** Runs Electron-native settings side effects on main whenever backend pushes a settings snapshot. */
export function installBackendNativeSettingsEffects(
  nativeSettings: NativeSettingsProjection,
  options: {
    canonicalUserDataPath: string
    profileId: string
    hangWatchdog: MainThreadHangWatchdogHandle | null
  }
): () => void {
  followNativeSettingChanges(nativeSettings, options)
  return nativeSettings.onSettingsChanged((updates, settings) => {
    if ('theme' in updates) {
      nativeTheme.themeSource = settings.theme
    }
    if ('appIcon' in updates) {
      void import('../../window/desktop-integration/app-icon')
        .then(({ applyAppIcon }) => applyAppIcon(settings.appIcon))
        .catch(() => {})
    }
    if ('uiLanguage' in updates) {
      void setMainUiLanguage(settings.uiLanguage)
        .then(() => {
          rebuildAppMenu()
          rebuildSystemTrayMenu()
        })
        .catch(() => {})
    }
    if (APPEARANCE_MENU_KEYS.some((key) => key in updates)) {
      rebuildAppMenu()
    }
    if ('httpProxyUrl' in updates || 'httpProxyBypassRules' in updates) {
      const profiles = getLoadedBrowserSessionRegistry()?.listMaterializedProfiles() ?? []
      void Promise.allSettled([
        applyElectronProxySettings(settings),
        applyBrowserSessionProxies(profiles, settings),
        applyProxyToElectronUpdaterSession(settings)
      ])
    }
  })
}
