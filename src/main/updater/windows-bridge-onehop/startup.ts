import { app, nativeTheme } from 'electron'
import type { Logger } from 'electron-updater'
import { isReleaseChannel } from '../../../shared/updater/release-channel'
import { resolveAutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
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
import { resolveWindowsUpdateInstallDirectoryAsync } from '../lifecycle/windows-update-install-directory'
import { createUpdaterDiagnosticLogger } from '../linux-package/linux-package-install-diagnostic'
import { getEmergencyUpdateFloor } from '../releases/updater-emergency-policy'
import { applyEmergencyUpdateFloor } from '../releases/updater-release-policy'
import {
  clearRuntimeRestartMarker,
  writeRuntimeRestartMarker
} from '../../runtime/rpc/server/runtime-restart-marker-file'
import { WINDOWS_UPDATE_INSTALL_EXIT_TIMEOUT_MS } from '../update-install-exit-watchdog'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { setStartupUpdateInstallInProgress } from '../updater-service-slot'
import { isWindowsBridgeOneHopEnabled } from './config'
import { resolveDefaultOneHopFeed } from './feed'
import { createFinishingUpdateWindow } from './finishing-window'
import { runWindowsBridgeOneHop, type OneHopAutoUpdater } from './runner'
import { readOneHopState, readWindowsUpdateOrigin, writeOneHopState } from './trigger'

function createElectronAutoUpdaterAdapter(): OneHopAutoUpdater {
  const updater = loadElectronAutoUpdater()
  let lastRawToken: Parameters<typeof updater.downloadUpdate>[0] | undefined
  let lastWrappedToken: { cancel: () => void } | undefined

  return {
    get autoDownload() {
      return updater.autoDownload
    },
    set autoDownload(value) {
      updater.autoDownload = value
    },
    get allowDowngrade() {
      return updater.allowDowngrade
    },
    set allowDowngrade(value) {
      updater.allowDowngrade = value
    },
    get disableDifferentialDownload() {
      return updater.disableDifferentialDownload
    },
    set disableDifferentialDownload(value) {
      updater.disableDifferentialDownload = value
    },
    get autoInstallOnAppQuit() {
      return updater.autoInstallOnAppQuit
    },
    set autoInstallOnAppQuit(value) {
      updater.autoInstallOnAppQuit = value
    },
    get autoRunAppAfterInstall() {
      return updater.autoRunAppAfterInstall
    },
    set autoRunAppAfterInstall(value) {
      updater.autoRunAppAfterInstall = value
    },
    get allowPrerelease() {
      return updater.allowPrerelease
    },
    set allowPrerelease(value) {
      updater.allowPrerelease = value
    },
    get logger() {
      return updater.logger
    },
    set logger(value) {
      if (
        value &&
        typeof value === 'object' &&
        'info' in value &&
        'warn' in value &&
        'error' in value
      ) {
        const candidate: Logger = createUpdaterDiagnosticLogger()
        updater.logger = candidate
      }
    },
    setInstallDirectory: (installDirectory) => {
      // NsisUpdater reads installDirectory, which the cross-platform AppUpdater type omits.
      Object.assign(updater, { installDirectory })
    },
    setFeedURL: (options) => updater.setFeedURL(options),
    checkForUpdates: async () => {
      const result = await updater.checkForUpdates()
      if (!result) {
        return null
      }
      lastRawToken = result.cancellationToken
      const wrapped = result.cancellationToken
        ? { cancel: () => result.cancellationToken?.cancel() }
        : undefined
      lastWrappedToken = wrapped
      return {
        isUpdateAvailable: result.isUpdateAvailable,
        updateInfo: result.updateInfo,
        cancellationToken: wrapped
      }
    },
    downloadUpdate: (token) =>
      updater.downloadUpdate(token && token === lastWrappedToken ? lastRawToken : undefined),
    quitAndInstall: (isSilent, isForceRunAfter) =>
      updater.quitAndInstall(isSilent, isForceRunAfter),
    subscribeDownloadProgress: (listener) => {
      const handler = (progress: { percent: number }): void => listener(progress.percent)
      updater.on('download-progress', handler)
      return () => updater.off('download-progress', handler)
    },
    subscribeError: (listener) => {
      const handler = (error: Error): void => listener(error)
      updater.on('error', handler)
      return () => updater.off('error', handler)
    },
    subscribeProxyLogin: () => {
      updater.on('login', handleElectronUpdaterProxyLogin)
      return () => updater.off('login', handleElectronUpdaterProxyLogin)
    }
  }
}

/**
 * Runs on packaged Windows desktop startup right after foundation/settings load and before
 * main-window/runtime creation. Always fails open to `'continue'` unless a silent install handoff
 * is actively quitting this process.
 */
export async function runWindowsBridgeOneHopStartup(): Promise<'installing' | 'continue'> {
  if (process.platform !== 'win32' || !app.isPackaged || state.isServeMode) {
    return 'continue'
  }
  const enabled = isWindowsBridgeOneHopEnabled()
  if (!enabled) {
    return 'continue'
  }
  const originVersion = await readWindowsUpdateOrigin(process.resourcesPath)
  if (!originVersion) {
    return 'continue'
  }

  let exitTimer: ReturnType<typeof setTimeout> | null = null
  let restartMarkerUserDataPath: string | null = null
  const armStartupExitWatchdog = (userDataPath: string): void => {
    if (exitTimer) {
      return
    }
    restartMarkerUserDataPath = userDataPath
    void writeRuntimeRestartMarker(userDataPath, 'update')
    exitTimer = setTimeout(() => {
      recordUpdaterLifecycle(
        'install_exit_watchdog_fired',
        { timeoutMs: WINDOWS_UPDATE_INSTALL_EXIT_TIMEOUT_MS },
        {
          level: 'warn',
          message: `One-hop shutdown did not finish within ${WINDOWS_UPDATE_INSTALL_EXIT_TIMEOUT_MS}ms; forcing exit so NSIS can relaunch`
        }
      )
      app.exit(0)
    }, WINDOWS_UPDATE_INSTALL_EXIT_TIMEOUT_MS)
    exitTimer.unref?.()
  }
  const disarmStartupExitWatchdog = (): void => {
    if (exitTimer) {
      clearTimeout(exitTimer)
      exitTimer = null
      if (restartMarkerUserDataPath) {
        void clearRuntimeRestartMarker(restartMarkerUserDataPath)
      }
    }
  }

  try {
    const userDataPath = getCanonicalUserDataPath()
    const currentVersion = app.getVersion()
    const nativeSettings = state.nativeSettings
    const settings = nativeSettings?.getSettings()
    const ui = nativeSettings?.getUI()
    const rawChannelOverride = ui?.releaseChannelOverride
    const releaseChannelOverride = isReleaseChannel(rawChannelOverride) ? rawChannelOverride : null
    const teamPolicy = applyEmergencyUpdateFloor(
      getActiveTeamCapabilities()?.teamPolicy,
      getEmergencyUpdateFloor(),
      currentVersion
    )

    const result = await runWindowsBridgeOneHop({
      enabled,
      platform: process.platform,
      arch: process.arch,
      isPackaged: app.isPackaged,
      isServeMode: state.isServeMode,
      isOrcadSidecar: isOrcadSidecarLaunch(),
      currentVersion,
      originVersion,
      teamPolicy,
      automaticUpdateMode: resolveAutomaticUpdateMode(settings),
      releaseChannelOverride,
      updateDelayDays: normalizeUpdateDelayDays(settings?.updateDelayDays),
      readState: () => readOneHopState(userDataPath),
      writeState: (next) => writeOneHopState(userDataPath, next),
      prepareProxy: async () => {
        await state.initialProxyApplicationReady
        if (settings) {
          await applyProxyToElectronUpdaterSession(settings)
        }
      },
      resolveFeed: resolveDefaultOneHopFeed,
      loadAutoUpdater: createElectronAutoUpdaterAdapter,
      createUpdaterLogger: createUpdaterDiagnosticLogger,
      resolveInstallDirectory: () =>
        resolveWindowsUpdateInstallDirectoryAsync(process.platform, process.execPath),
      createFinishingWindow: () => {
        if (settings?.theme) {
          nativeTheme.themeSource = settings.theme
        }
        return createFinishingUpdateWindow()
      },
      setStartupUpdateInstallInProgress,
      armExitWatchdog: () => armStartupExitWatchdog(userDataPath),
      disarmExitWatchdog: disarmStartupExitWatchdog,
      subscribeBeforeQuit: (listener) => {
        app.once('before-quit', listener)
        return () => {
          app.off('before-quit', listener)
        }
      },
      recordLifecycle: recordUpdaterLifecycle
    })
    return result.action
  } catch (error) {
    console.warn('[updater] Windows bridge one-hop startup failed open:', error)
    disarmStartupExitWatchdog()
    setStartupUpdateInstallInProgress(false)
    return 'continue'
  }
}
