// COMPAT(win-onehop-bridge): remove once SignPath->Azure switch completes and bridge release B is retired.
import { app, nativeTheme } from 'electron'
import { resolveAutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import { isReleaseChannel } from '../../../shared/updater/release-channel'
import { normalizeUpdateDelayDays } from '../../../shared/updater/update-delay'
import { getActiveTeamCapabilities } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { mainProcessState as state } from '../../startup/main-process-state'
import { isOrcadSidecarLaunch } from '../../window/activation/foreground-activation-policy'
import { loadElectronAutoUpdater } from '../electron-updater-loader'
import {
  applyProxyToElectronUpdaterSession,
  handleElectronUpdaterProxyLogin
} from '../lifecycle/electron-updater-proxy-session'
import { resolveWindowsUpdateInstallDirectory } from '../lifecycle/windows-update-install-directory'
import { createUpdaterDiagnosticLogger } from '../linux-package/linux-package-install-diagnostic'
import { resolveDefaultReleaseFeed } from '../releases/resolve-default-release-feed'
import { getEmergencyUpdateFloor } from '../releases/updater-emergency-policy'
import { applyEmergencyUpdateFloor } from '../releases/updater-release-policy'
import {
  armUpdateInstallExitWatchdog,
  disarmUpdateInstallExitWatchdog
} from '../update-install-exit-watchdog'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { setStartupUpdateInstallInProgress } from '../updater-service-slot'
import { createFinishingUpdateWindow } from './finishing-window'
import { runWindowsBridgeOneHop } from './runner'
import { readOneHopState, writeOneHopState } from './trigger'

export async function runWindowsBridgeOneHopStartup(
  originVersion: string
): Promise<'installing' | 'continue'> {
  try {
    const userDataPath = getCanonicalUserDataPath()
    const currentVersion = app.getVersion()
    const nativeSettings = state.nativeSettings
    const settings = nativeSettings?.getSettings()
    const ui = nativeSettings?.getUI()
    const rawChannelOverride = ui?.releaseChannelOverride
    const releaseChannelOverride = isReleaseChannel(rawChannelOverride) ? rawChannelOverride : null
    const updateDelayDays = normalizeUpdateDelayDays(settings?.updateDelayDays)
    const teamPolicy = applyEmergencyUpdateFloor(
      getActiveTeamCapabilities()?.teamPolicy,
      getEmergencyUpdateFloor(),
      currentVersion
    )

    const result = await runWindowsBridgeOneHop({
      arch: process.arch,
      isOrcadSidecar: isOrcadSidecarLaunch(),
      currentVersion,
      originVersion,
      teamPolicy,
      automaticUpdateMode: resolveAutomaticUpdateMode(settings),
      readState: () => readOneHopState(userDataPath),
      writeState: (next) => writeOneHopState(userDataPath, next),
      prepareProxy: async () => {
        await state.initialProxyApplicationReady
        if (settings) {
          await applyProxyToElectronUpdaterSession(settings)
        }
      },
      resolveFeed: (signal) =>
        resolveDefaultReleaseFeed({
          currentVersion,
          team: teamPolicy,
          includePrerelease: false,
          memberChannel: releaseChannelOverride,
          ignoreDelay: false,
          getUpdateDelayDays: () => updateDelayDays,
          signal
        }),
      loadAutoUpdater: loadElectronAutoUpdater,
      createUpdaterLogger: createUpdaterDiagnosticLogger,
      resolveInstallDirectory: () =>
        resolveWindowsUpdateInstallDirectory(process.platform, process.execPath),
      createFinishingWindow: () => {
        if (settings?.theme) {
          nativeTheme.themeSource = settings.theme
        }
        return createFinishingUpdateWindow()
      },
      setStartupUpdateInstallInProgress,
      armExitWatchdog: () => armUpdateInstallExitWatchdog(),
      disarmExitWatchdog: disarmUpdateInstallExitWatchdog,
      subscribeBeforeQuit: (listener) => {
        app.once('before-quit', listener)
        return () => {
          app.off('before-quit', listener)
        }
      },
      onProxyLogin: handleElectronUpdaterProxyLogin,
      recordLifecycle: recordUpdaterLifecycle
    })
    return result.action
  } catch (error) {
    console.warn('[updater] Windows bridge one-hop startup failed open:', error)
    disarmUpdateInstallExitWatchdog()
    setStartupUpdateInstallInProgress(false)
    return 'continue'
  }
}
