import { app } from 'electron'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { MainThreadHangWatchdogHandle } from '../hang-watchdog/main-thread-hang-watchdog'
import { writeHttp1CompatibilityMarker } from './network-compatibility/http1-compatibility-marker'
import { syncMacMenuBarIcon } from './main-window/main-window-actions'
import { isTeamBrowserExtensionsBlocked } from '../browser/browser-team-policy'
import { onTeamFeatureBlockChanged } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/orca-profiles/orca-cloud-team-policy'
import { loadBrowserHub } from '../browser/hub/browser-hub-loader'
import { writeGpuPreferenceMarker } from './gpu-preference/gpu-preference-marker'
import { normalizeGpuPreference } from '#shared/settings/gpu-preference'
import { mainProcessState } from './main-process-state'
import type { WindowsGpuPreferenceTrigger } from './gpu-preference/windows-gpu-preference-plan'
import { enqueueGpuPreferenceRegistrySync } from './gpu-preference/windows-gpu-preference-sync-queue'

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

/** Startup GPU choice: the pre-ready marker for Chromium and, on Windows, the per-app graphics registry value. */
function applyGpuPreferenceSetting(
  value: unknown,
  trigger: WindowsGpuPreferenceTrigger,
  options: { canonicalUserDataPath: string; profileId: string }
): void {
  const preference = normalizeGpuPreference(value)
  writeGpuPreferenceMarker(options.canonicalUserDataPath, preference, options.profileId)
  // A safe-graphics launch is recovering from GPU crashes; do not reinforce the choice that may cause them.
  // Dev runs share electron.exe with every Electron app, so only a packaged exe gets a registry value.
  if (
    process.platform === 'win32' &&
    app.isPackaged &&
    !mainProcessState.gpuFallbackActiveThisLaunch
  ) {
    // Queued including the lazy import, so a restart can wait for the whole sync.
    void enqueueGpuPreferenceRegistrySync(() =>
      import('./gpu-preference/windows-gpu-preference-registry').then(
        ({ syncWindowsGpuPreferenceRegistry }) =>
          syncWindowsGpuPreferenceRegistry({
            preference,
            trigger,
            exePath: process.execPath,
            userDataPath: options.canonicalUserDataPath
          })
      )
    )
  }
}

/** Main's native effects of settings changes: the pre-ready HTTP/1 and GPU markers, extensions and menu-bar icon. */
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
  // Refresh at startup too: the marker may be missing and an update can move the exe path.
  applyGpuPreferenceSetting(nativeSettings.getSettings().gpuPreference, 'startup', options)
  nativeSettings.onSettingsChanged((updates, settings) => {
    if ('electronHttp1CompatibilityMode' in updates) {
      writeHttp1CompatibilityMarker(
        options.canonicalUserDataPath,
        settings.electronHttp1CompatibilityMode === true,
        options.profileId
      )
    }
    if ('gpuPreference' in updates) {
      applyGpuPreferenceSetting(settings.gpuPreference, 'change', options)
    }
    if ('browserExtensionsEnabled' in updates) {
      syncBrowserExtensionSupport(nativeSettings)
    }
    if ('showMenuBarIcon' in updates) {
      options.hangWatchdog?.setMenuBarIconSetting(settings.showMenuBarIcon !== false)
      // Store owns settings mutations; sync every menu-bar toggle through this listener.
      syncMacMenuBarIcon(settings.showMenuBarIcon !== false)
    }
  })
}
