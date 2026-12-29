import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { MainThreadHangWatchdogHandle } from '../hang-watchdog/main-thread-hang-watchdog'
import { syncAnimationOffloadMarker } from './animation-offload/animation-offload'
import { writeHttp1CompatibilityMarker } from './network-compatibility/http1-compatibility-marker'
import { syncMacMenuBarIcon } from './main-window/main-window-actions'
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

export function followHttp1CompatibilityMode(
  nativeSettings: NativeSettingsProjection,
  userDataPath: string,
  profileId: string
): () => void {
  const sync = () =>
    writeHttp1CompatibilityMarker(
      userDataPath,
      nativeSettings.getSettings().electronHttp1CompatibilityMode === true,
      profileId
    )
  sync()
  return nativeSettings.onSettingsChanged((updates) => {
    if ('electronHttp1CompatibilityMode' in updates) {
      sync()
    }
  })
}

export function followNativeSettingChanges(
  nativeSettings: NativeSettingsProjection,
  hangWatchdog: MainThreadHangWatchdogHandle | null,
  profileId: string
): void {
  onTeamFeatureBlockChanged(ORCA_CLOUD_TEAM_POLICY_FLAGS.browserExtensions, () =>
    syncBrowserExtensionSupport(nativeSettings)
  )
  followAnimationOffload(nativeSettings, profileId)
  nativeSettings.onSettingsChanged((updates, settings) => {
    if ('browserExtensionsEnabled' in updates) {
      syncBrowserExtensionSupport(nativeSettings)
    }
    if ('showMenuBarIcon' in updates) {
      hangWatchdog?.setMenuBarIconSetting(settings.showMenuBarIcon !== false)
      // Store owns settings mutations; sync every menu-bar toggle through this listener.
      syncMacMenuBarIcon(settings.showMenuBarIcon !== false)
    }
  })
}

export function followAnimationOffload(
  nativeSettings: NativeSettingsProjection,
  profileId: string
): () => void {
  const syncAnimationOffload = (): void =>
    void syncAnimationOffloadMarker(profileId, nativeSettings.getSettings())
  syncAnimationOffload()
  const stopRollout = onRolloutConfigReceived(syncAnimationOffload)
  const stopSettings = nativeSettings.onSettingsChanged((updates, settings) => {
    if ('experimentalAnimationOffload' in updates) {
      void syncAnimationOffloadMarker(profileId, settings, { clearPause: true })
    }
  })
  return () => {
    stopSettings()
    stopRollout()
  }
}
