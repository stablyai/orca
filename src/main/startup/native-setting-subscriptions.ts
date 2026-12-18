import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { MainThreadHangWatchdogHandle } from '../hang-watchdog/main-thread-hang-watchdog'
import { writeHttp1CompatibilityMarker } from './network-compatibility/http1-compatibility-marker'
import { syncMacMenuBarIcon } from './main-window/main-window-actions'
import { applyWindowsTrayAgentPanelSetting, destroySystemTray } from '../tray/system-tray'
import { loadBrowserHub } from '../browser/hub/browser-hub-loader'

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
      // Extension sessions attach to the hub's browser profiles.
      void Promise.all([
        import('../browser/extensions/browser-extension-startup'),
        loadBrowserHub()
      ])
        .then(([{ switchBrowserExtensionSupport }]) => switchBrowserExtensionSupport(enabled))
        .catch((error: unknown) =>
          console.warn('[browser-extensions] Could not switch browser extension support:', error)
        )
    }
    if ('showMenuBarIcon' in updates) {
      options.hangWatchdog?.setMenuBarIconSetting(settings.showMenuBarIcon !== false)
      // Store owns settings mutations; sync every menu-bar toggle through this listener.
      syncMacMenuBarIcon(settings.showMenuBarIcon !== false)
    }
    // Only macOS reads this setting; elsewhere a rebuild would tear down a tray it cannot bring back.
    if ('showMenuBarAgentPanel' in updates && process.platform === 'darwin') {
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
