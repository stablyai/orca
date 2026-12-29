import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { MainThreadHangWatchdogHandle } from '../hang-watchdog/main-thread-hang-watchdog'
import { syncAnimationOffloadMarker } from './animation-offload/animation-offload'
import { writeHttp1CompatibilityMarker } from './network-compatibility/http1-compatibility-marker'
import { syncTrayIconVisibility } from './main-window/main-window-actions'
import { isTeamBrowserExtensionsBlocked } from '../browser/browser-team-policy'
import { onTeamFeatureBlockChanged } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import { onRolloutConfigReceived } from '../updater/rollout/rollout-flags'
import { loadBrowserHub } from '../browser/hub/browser-hub-loader'

function syncBrowserExtensionSupport(nativeSettings: NativeSettingsProjection): void {
  // Extension sessions attach to the hub's browser profiles.
  void Promise.all([import('../browser/extensions/browser-extension-startup'), loadBrowserHub()])
    .then(([{ switchBrowserExtensionSupport }]) =>
      switchBrowserExtensionSupport(
        nativeSettings.getSettings().browserExtensionsEnabled !== false &&
          !isTeamBrowserExtensionsBlocked()
      )
    )
    .catch((error: unknown) =>
      console.warn('[browser-extensions] Could not switch browser extension support:', error)
    )
}

/** Main's native effects of settings changes: the pre-ready markers, extensions and menu-bar icon. */
export function followNativeSettingChanges(
  nativeSettings: NativeSettingsProjection,
  options: {
    canonicalUserDataPath: string
    profileId: string
    hangWatchdog: MainThreadHangWatchdogHandle | null
  }
): void {
  onTeamFeatureBlockChanged(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserExtensions, () =>
    syncBrowserExtensionSupport(nativeSettings)
  )
  const syncAnimationOffload = (): void =>
    void syncAnimationOffloadMarker(options.profileId, nativeSettings.getSettings())
  syncAnimationOffload()
  onRolloutConfigReceived(syncAnimationOffload)
  nativeSettings.onSettingsChanged((updates, settings) => {
    if ('electronHttp1CompatibilityMode' in updates) {
      writeHttp1CompatibilityMarker(
        options.canonicalUserDataPath,
        settings.electronHttp1CompatibilityMode === true,
        options.profileId
      )
    }
    if ('experimentalAnimationOffload' in updates) {
      void syncAnimationOffloadMarker(options.profileId, settings, { clearPause: true })
    }
    if ('browserExtensionsEnabled' in updates) {
      syncBrowserExtensionSupport(nativeSettings)
    }
    if ('showMenuBarIcon' in updates) {
      options.hangWatchdog?.setMenuBarIconSetting(settings.showMenuBarIcon !== false)
      // Store owns settings mutations; sync every menu-bar toggle through this listener.
      syncTrayIconVisibility(settings.showMenuBarIcon !== false)
    }
  })
}
