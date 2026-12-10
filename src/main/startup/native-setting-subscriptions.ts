import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { MainThreadHangWatchdogHandle } from '../hang-watchdog/main-thread-hang-watchdog'
import { writeHttp1CompatibilityMarker } from './network-compatibility/http1-compatibility-marker'
import { syncMacMenuBarIcon } from './main-window/main-window-actions'
import { applyWindowsTrayAgentPanelSetting, destroySystemTray } from '../tray/system-tray'

/** Main's native effects of settings changes: the pre-ready HTTP/1 marker, extensions and menu-bar icon. */
export function followNativeSettingChanges(
  nativeSettings: NativeSettingsProjection,
  options: {
    canonicalUserDataPath: string
    profileId: string
    hangWatchdog: MainThreadHangWatchdogHandle | null
  }
): void {
  nativeSettings.onSettingsChanged((updates, settings) => {
    if ('electronHttp1CompatibilityMode' in updates) {
      writeHttp1CompatibilityMarker(
        options.canonicalUserDataPath,
        settings.electronHttp1CompatibilityMode === true,
        options.profileId
      )
    }
    if ('browserExtensionsEnabled' in updates) {
      const enabled = settings.browserExtensionsEnabled !== false
      void import('../browser/extensions/browser-extension-startup')
        .then(({ switchBrowserExtensionSupport }) => switchBrowserExtensionSupport(enabled))
        .catch((error: unknown) =>
          console.warn('[browser-extensions] Could not switch browser extension support:', error)
        )
    }
    if ('showMenuBarIcon' in updates) {
      options.hangWatchdog?.setMenuBarIconSetting(settings.showMenuBarIcon !== false)
      // Store owns settings mutations; sync every menu-bar toggle through this listener.
      syncMacMenuBarIcon(settings.showMenuBarIcon !== false)
    }
    if ('showMenuBarAgentPanel' in updates) {
      // Panel mode is fixed when the icon is created; rebuild it so the toggle applies now, with the
      // visibility current after teardown so a hide made meanwhile is not undone.
      void destroySystemTray().then(() =>
        syncMacMenuBarIcon(nativeSettings.getSettings().showMenuBarIcon !== false)
      )
    }
    if ('showTrayAgentPanel' in updates) {
      // Windows applies the toggle to the live icon at once; other platforms ignore it.
      applyWindowsTrayAgentPanelSetting()
    }
  })
}
