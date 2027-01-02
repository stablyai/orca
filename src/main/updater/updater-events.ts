import { app } from 'electron'
import {
  isMacInstallerReady,
  registerMacUpdaterEvents,
  resetMacInstallState
} from './mac-install/updater-mac-install'
import { compareVersions } from './releases/updater-fallback'
import { getSourceBuild } from '../local-builds/source-build'
import { releaseOfSourceBuild } from '#shared/updater/source-build'
import { updateInfoDaemonProtocolError } from './releases/updater-daemon-protocol-hold'
import { fetchChangelog } from './releases/updater-changelog'
import { getUnsupportedSystemUpdate } from './releases/updater-system-requirement'
import type { UpdaterHandlerContext } from './updater-handler-context'
import { recordUpdaterLifecycle } from './updater-lifecycle-diagnostics'
import {
  getRetainedLinuxPackageManualInstallStatus,
  resolveLinuxPackageDownloadedStatus,
  shouldIgnoreDownloadedUpdateEvent
} from './linux-package/linux-package-downloaded-status'
import { isExternallyManagedLinuxInstall } from './linux-package/linux-update-package-type'
import * as linuxPackageRecovery from './linux-package/linux-package-update-recovery'
import {
  preExtractDownloadedAppImageUpdate,
  rememberAppImageUpdateCopy
} from '../cli/appimage/appimage-copy-pre-extraction'
import { prestageBunAotRuntimeForUpdate } from '../bun-runtime/bun-aot-runtime-lifecycle'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS
} from './lifecycle/updater-state'

function currentRelease(): string {
  const version = app.getVersion()
  return getSourceBuild() ? releaseOfSourceBuild(version) : version
}

export function registerAutoUpdaterHandlers({
  autoUpdater,
  clearBackgroundCheckLaunchPending,
  clearAvailableUpdateContext,
  consumeMissingManifestPrereleaseFallbackResult,
  getPublishingWindowLastGoodCheck,
  getMissingManifestPrereleaseFallbackUserInitiated,
  getCurrentStatus,
  getActiveUpdateCheckEventAttemptId,
  getKnownReleaseUrl,
  getPendingInstallVersion,
  getUserInitiatedCheck,
  handleQuitAndInstallFailure,
  isQuitAndInstallHandoffActive,
  hasInstallableDownloadedVersion,
  isLocalBuildCheck,
  isPinnedBuildCheck,
  shouldHandleUpdaterErrorEvent,
  clearUpdateAvailableEventPending,
  isActiveUpdateCheckAttempt,
  markUpdateCheckEventAttempt,
  markUpdateAvailableEventPending,
  markMissingManifestPrereleaseFallbackChecking,
  performQuitAndInstall,
  commitStagedMacInstall,
  finishMacStaging,
  failMacStaging,
  isAwaitingMacStaging,
  isMacStagingDeferredToInstall,
  shouldAcceptDownloadedUpdate,
  watchMacStaging,
  shouldDeferMacQuitForInstall,
  recordCompletedUpdateCheck,
  restoreReleaseUpdateSource,
  sendCheckFailureStatus,
  sendErrorStatus,
  sendStatus,
  hasActiveDownloadAttempt,
  publishDownloadProgress,
  handleDownloadErrorEvent,
  publishUpdateOffer,
  scheduleAutomaticUpdateCheck,
  shouldSuppressMissingManifestPrereleaseFallbackEvent,
  suppressMissingManifestPrereleaseFallbackPromiseFailure,
  offerAvailableVersion,
  clearUserInitiatedCheck
}: UpdaterHandlerContext): void {
  registerMacUpdaterEvents({
    getCurrentStatus,
    hasInstallableDownloadedVersion,
    getPendingInstallVersion,
    getKnownReleaseUrl,
    performQuitAndInstall,
    commitStagedMacInstall,
    finishMacStaging,
    failMacStaging,
    isAwaitingMacStaging,
    shouldDeferMacQuitForInstall,
    sendStatus
  })

  autoUpdater.on('checking-for-update', () => {
    if (!markUpdateCheckEventAttempt()) {
      return
    }
    clearBackgroundCheckLaunchPending()
    resetMacInstallState()
    clearAvailableUpdateContext()
    markMissingManifestPrereleaseFallbackChecking()
    const fallbackUserInitiated = getMissingManifestPrereleaseFallbackUserInitiated()
    const wasUserInitiated = fallbackUserInitiated ?? getUserInitiatedCheck()
    sendStatus({ state: 'checking', userInitiated: wasUserInitiated || undefined })
  })

  autoUpdater.on('update-available', (info) => {
    const attemptId = getActiveUpdateCheckEventAttemptId()
    if (attemptId === null) {
      return
    }
    clearBackgroundCheckLaunchPending()
    const missingManifestFallback = consumeMissingManifestPrereleaseFallbackResult()
    const publishingWindowLastGoodCheck = getPublishingWindowLastGoodCheck()
    const wasUserInitiated = missingManifestFallback?.userInitiated ?? getUserInitiatedCheck()
    clearUserInitiatedCheck()

    // Local builds check live daemon protocols before their feed starts.
    const daemonProtocolError = isLocalBuildCheck() ? null : updateInfoDaemonProtocolError(info)
    if (daemonProtocolError && isPinnedBuildCheck()) {
      clearAvailableUpdateContext()
      sendStatus({
        state: 'error',
        ...daemonProtocolError,
        retryable: false,
        userInitiated: true
      })
      restoreReleaseUpdateSource()
      return
    }

    // Explicit local or pinned builds may downgrade; release checks remain newer-only and never lower the daemon protocol.
    if (
      !isLocalBuildCheck() &&
      !isPinnedBuildCheck() &&
      (compareVersions(info.version, currentRelease()) <= 0 || daemonProtocolError)
    ) {
      clearAvailableUpdateContext()
      if (missingManifestFallback || publishingWindowLastGoodCheck) {
        // A missing primary manifest is transient; retain the short retry cadence.
        scheduleAutomaticUpdateCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
      } else {
        recordCompletedUpdateCheck()
        if (!wasUserInitiated) {
          scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
        }
      }
      sendStatus(
        getRetainedLinuxPackageManualInstallStatus() ?? {
          state: 'not-available',
          userInitiated: wasUserInitiated || undefined
        }
      )
      return
    }

    // A transiently older offer must not discard the retained recovery package.
    linuxPackageRecovery.clearTrackedLinuxPackageArtifactForOtherVersion(info.version)

    markUpdateAvailableEventPending(attemptId)
    void (async () => {
      try {
        const isRoutineRelease = !isLocalBuildCheck() && !isPinnedBuildCheck()
        const [changelog, externallyManaged] = await Promise.all([
          isRoutineRelease
            ? fetchChangelog(info.version, app.getVersion()).catch(() => null)
            : Promise.resolve(null),
          isExternallyManagedLinuxInstall({
            version: info.version,
            isRoutineRelease
          }).catch(() => false)
        ])

        if (!isActiveUpdateCheckAttempt(attemptId)) {
          return
        }
        if (getCurrentStatus().state !== 'checking' && getCurrentStatus().state !== 'idle') {
          return
        }

        // A concurrent error during the fetch must not leave stale available state.
        offerAvailableVersion(info.version)
        // Dev jumps must not suppress real background checks by persisting lastUpdateCheckAt.
        if (isRoutineRelease) {
          if (missingManifestFallback || publishingWindowLastGoodCheck) {
            // Keep probing until the newest release finishes publishing.
            scheduleAutomaticUpdateCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
          } else {
            recordCompletedUpdateCheck()
            if (!wasUserInitiated) {
              scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
            }
          }
        }

        publishUpdateOffer(
          getRetainedLinuxPackageManualInstallStatus() ?? {
            state: 'available',
            version: info.version,
            changelog,
            // Tell clients this host cannot self-update before offering a download.
            ...(externallyManaged ? { externallyManaged: true } : {})
          },
          {
            eligible:
              isRoutineRelease && !missingManifestFallback && !publishingWindowLastGoodCheck,
            backgroundCheck: !wasUserInitiated && !getUserInitiatedCheck()
          }
        )
      } finally {
        clearUpdateAvailableEventPending(attemptId)
      }
    })()
  })

  autoUpdater.on('update-not-available', (info) => {
    if (getActiveUpdateCheckEventAttemptId() === null) {
      return
    }
    clearBackgroundCheckLaunchPending()
    resetMacInstallState()
    const retainedStatus = getRetainedLinuxPackageManualInstallStatus()
    const missingManifestFallback = consumeMissingManifestPrereleaseFallbackResult()
    const publishingWindowLastGoodCheck = getPublishingWindowLastGoodCheck()
    const wasUserInitiated = missingManifestFallback?.userInitiated ?? getUserInitiatedCheck()
    const localBuildCheck = isLocalBuildCheck()
    // Release the pin after unpinned outcomes so later background checks can change feeds.
    const pinnedBuildCheck = isPinnedBuildCheck()
    clearUserInitiatedCheck()
    clearAvailableUpdateContext()
    if (!localBuildCheck && !pinnedBuildCheck) {
      if (missingManifestFallback || publishingWindowLastGoodCheck) {
        // Transient publishing-window results must not defer checks for a full day.
        scheduleAutomaticUpdateCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
      } else {
        recordCompletedUpdateCheck()
        if (!wasUserInitiated) {
          scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
        }
      }
    }
    const unsupportedSystemUpdate = getUnsupportedSystemUpdate(info, app.getVersion())
    // Preserve manual-install recovery when a recheck finds no newer release.
    sendStatus(
      retainedStatus ?? {
        state: 'not-available',
        userInitiated: wasUserInitiated || undefined,
        ...(unsupportedSystemUpdate ? { unsupportedSystemUpdate } : {})
      }
    )
    if (localBuildCheck || pinnedBuildCheck) {
      restoreReleaseUpdateSource()
    }
  })

  autoUpdater.on('download-progress', (progress) => {
    if (!hasActiveDownloadAttempt()) {
      return
    }
    clearBackgroundCheckLaunchPending()
    const version = getPendingInstallVersion()
    linuxPackageRecovery.clearTrackedLinuxPackageArtifactForOtherVersion(version)
    if (typeof progress.delta === 'number' && !(progress.delta > 0) && progress.transferred !== 0) {
      return
    }
    publishDownloadProgress(version, Math.round(progress.percent), progress.transferred)
  })

  autoUpdater.on('update-downloaded', (info) => {
    // An older download can finish after a new target replaces it.
    const obsolete = shouldIgnoreDownloadedUpdateEvent(
      getCurrentStatus(),
      info.version,
      getPendingInstallVersion()
    )
    if (!shouldAcceptDownloadedUpdate(info.version, obsolete)) {
      return
    }
    clearBackgroundCheckLaunchPending()
    if (
      !isLocalBuildCheck() &&
      !isPinnedBuildCheck() &&
      compareVersions(info.version, app.getVersion()) <= 0
    ) {
      clearAvailableUpdateContext()
      linuxPackageRecovery.clearTrackedLinuxPackageArtifact()
      sendStatus({ state: 'not-available' })
      return
    }
    const macInstallerReady = process.platform === 'darwin' ? isMacInstallerReady() : true
    recordUpdaterLifecycle('update_downloaded', { version: info.version, macInstallerReady })
    // Launch the updated daemon from its unpacked runtime, not the mounted AppImage.
    rememberAppImageUpdateCopy(
      preExtractDownloadedAppImageUpdate(info.downloadedFile, (filePath) =>
        linuxPackageRecovery.isInUpdaterPendingCache(filePath)
      )
    )
    void prestageBunAotRuntimeForUpdate(info.version)
    const linuxPackageStatus = resolveLinuxPackageDownloadedStatus(info)
    if (linuxPackageStatus) {
      sendStatus(linuxPackageStatus)
      return
    }
    // Squirrel must finish staging before macOS can install.
    if (process.platform === 'darwin' && !macInstallerReady && !isMacStagingDeferredToInstall()) {
      recordUpdaterLifecycle('macos_waiting_for_squirrel', { version: info.version })
      watchMacStaging(info.version)
      sendStatus({ state: 'downloading', percent: 100, version: info.version })
      return
    }
    sendStatus({ state: 'downloaded', version: info.version, releaseUrl: getKnownReleaseUrl() })
  })

  autoUpdater.on('error', (err) => {
    const message = err?.message ?? 'Unknown error'
    // Native Squirrel listeners own staging errors; MacUpdater also re-emits them here.
    if (isAwaitingMacStaging()) {
      return
    }
    // Recover quit state before suppression guards; native failures may arrive asynchronously.
    if (handleQuitAndInstallFailure(err)) {
      return
    }
    if (isQuitAndInstallHandoffActive()) {
      return
    }
    // Fallback promise handlers may own this error; preserve their context.
    if (shouldSuppressMissingManifestPrereleaseFallbackEvent(message, err)) {
      return
    }
    if (!shouldHandleUpdaterErrorEvent()) {
      return
    }
    clearBackgroundCheckLaunchPending()
    resetMacInstallState()
    suppressMissingManifestPrereleaseFallbackPromiseFailure(message)
    const missingManifestFallback = consumeMissingManifestPrereleaseFallbackResult()
    const wasUserInitiated = missingManifestFallback?.userInitiated ?? getUserInitiatedCheck()
    clearUserInitiatedCheck()
    const current = getCurrentStatus()
    if (current.state === 'checking') {
      void sendCheckFailureStatus(message, wasUserInitiated || undefined, 'event', err)
      return
    }
    if (handleDownloadErrorEvent(err)) {
      return
    }
    sendErrorStatus(message, wasUserInitiated || undefined, err)
    if (isLocalBuildCheck() || isPinnedBuildCheck()) {
      restoreReleaseUpdateSource()
    }
  })
}
