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
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { setMainUiLanguage } from '../../i18n/main-i18n'
import { scheduleRebuildAppMenu } from '../../menu/app-menu-rebuild-scheduler'
import { rebuildAppMenu } from '../../menu/register-app-menu'
import { rebuildSystemTrayMenu } from '../../tray/system-tray'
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

const MAIN_OWNED_UI_KEYS: readonly (keyof PersistedUIState)[] = [
  'lastUpdateCheckAt',
  'pendingUpdateNudgeId',
  'dismissedUpdateNudgeId',
  'dismissedUpdateVersion',
  'trayMinimizeNoticeShown',
  'windowMaximized',
  'windowFullScreen',
  'windowBounds',
  'dashboardPopoutBounds',
  'petWindowAnchor'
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
    const current = nativeSettings.getUI()
    const updates: Partial<PersistedUIState> = { ...ui }
    for (const key of MAIN_OWNED_UI_KEYS) {
      if (lastSharedUI ? !Object.is(current[key], lastSharedUI[key]) : Boolean(current[key])) {
        delete updates[key]
      }
    }
    lastSharedUI = ui
    void nativeSettings.requestCoreWrite({ kind: 'ui', updates })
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
  nativeSettings: NativeSettingsProjection
): () => void {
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
  })
}
