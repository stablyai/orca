import { errorMessage } from '#shared/errors/error-message'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import type { UpdaterCodedMessage } from '#shared/updater/updater-failure-copy'
import type { ElectronAutoUpdater } from './electron-updater-loader'
import type { UpdaterCollaborators } from './updater-collaborators'
import { abandonDeferredMacInstall } from './mac-install/updater-mac-install'

export type UpdaterHandlerContext = {
  autoUpdater: ElectronAutoUpdater
  clearBackgroundCheckLaunchPending: () => void
  clearAvailableUpdateContext: () => void
  consumeMissingManifestPrereleaseFallbackResult: () => { userInitiated: boolean } | null
  getPublishingWindowLastGoodCheck: () => { lastGoodTag: string } | null
  getMissingManifestPrereleaseFallbackUserInitiated: () => boolean | null
  getCurrentStatus: () => UpdateStatus
  getActiveUpdateCheckEventAttemptId: () => number | null
  getKnownReleaseUrl: () => string | undefined
  getPendingInstallVersion: () => string
  getUserInitiatedCheck: () => boolean
  handleQuitAndInstallFailure: (error?: unknown) => boolean
  isQuitAndInstallHandoffActive: () => boolean
  hasInstallableDownloadedVersion: () => boolean
  isLocalBuildCheck: () => boolean
  isPinnedBuildCheck: () => boolean
  shouldHandleUpdaterErrorEvent: () => boolean
  clearUpdateAvailableEventPending: (attemptId: number | null) => void
  isActiveUpdateCheckAttempt: (attemptId: number) => boolean
  markUpdateCheckEventAttempt: () => boolean
  markUpdateAvailableEventPending: (attemptId: number | null) => void
  markMissingManifestPrereleaseFallbackChecking: () => void
  performQuitAndInstall: () => void | Promise<void>
  commitStagedMacInstall: () => void
  finishMacStaging: () => string | null
  failMacStaging: (error: unknown) => void
  isAwaitingMacStaging: () => boolean
  isMacStagingDeferredToInstall: () => boolean
  shouldAcceptDownloadedUpdate: (version: string, obsolete: boolean) => boolean
  watchMacStaging: (version: string) => void
  shouldDeferMacQuitForInstall: () => boolean
  recordCompletedUpdateCheck: () => void
  restoreReleaseUpdateSource: () => void
  sendCheckFailureStatus: (
    message: string,
    userInitiated?: boolean,
    source?: 'event' | 'promise' | 'fallback-promise',
    sourceError?: unknown
  ) => Promise<void>
  sendErrorStatus: (
    failure: string | UpdaterCodedMessage,
    userInitiated?: boolean,
    sourceError?: unknown
  ) => void
  sendStatus: (status: UpdateStatus) => void
  hasActiveDownloadAttempt: () => boolean
  publishDownloadProgress: (version: string, percent: number, transferred: number) => void
  handleDownloadErrorEvent: (error: unknown) => boolean
  publishUpdateOffer: (
    status: UpdateStatus,
    options: { eligible: boolean; backgroundCheck: boolean }
  ) => void
  scheduleAutomaticUpdateCheck: (delayMs: number) => void
  shouldSuppressMissingManifestPrereleaseFallbackEvent: (message: string, error: unknown) => boolean
  suppressMissingManifestPrereleaseFallbackPromiseFailure: (message: string) => void
  offerAvailableVersion: (version: string) => void
  clearUserInitiatedCheck: () => void
}

/** What electron-updater's events read from and tell the rest of the updater. */
export function createUpdaterHandlerContext(
  autoUpdater: ElectronAutoUpdater,
  updater: UpdaterCollaborators
): UpdaterHandlerContext {
  const {
    settings,
    feed,
    available,
    check,
    status,
    schedule,
    handoff,
    macStaging,
    results,
    failures,
    quitTimeInstall,
    installer,
    installs,
    downloads
  } = updater
  const { attempts, prereleaseFallback } = check
  return {
    autoUpdater,
    clearBackgroundCheckLaunchPending: () => check.endLaunch(),
    clearAvailableUpdateContext: () => available.clear(),
    consumeMissingManifestPrereleaseFallbackResult: () => prereleaseFallback.consumeResult(),
    getPublishingWindowLastGoodCheck: () => check.publishingWindowLastGood,
    getMissingManifestPrereleaseFallbackUserInitiated: () => prereleaseFallback.getUserInitiated(),
    getCurrentStatus: () => status.current,
    getActiveUpdateCheckEventAttemptId: () => attempts.activeEventId,
    getKnownReleaseUrl: () => available.releaseUrl ?? undefined,
    getPendingInstallVersion: () => status.pendingInstallVersion(),
    getUserInitiatedCheck: () => check.userInitiated,
    handleQuitAndInstallFailure: (error) => installer.recoverFromFailure(error),
    isQuitAndInstallHandoffActive: () => handoff.isInProgress,
    hasInstallableDownloadedVersion: () => available.isInstallable(),
    isLocalBuildCheck: () => feed.source === 'local',
    // Explicit pinned jumps may target versions older than the running build.
    isPinnedBuildCheck: () => feed.isPinnedBuild,
    shouldHandleUpdaterErrorEvent: () => results.ownsUpdaterError(),
    clearUpdateAvailableEventPending: (attemptId) => attempts.clearAvailableEventPending(attemptId),
    isActiveUpdateCheckAttempt: (attemptId) => attempts.isActive(attemptId),
    markUpdateCheckEventAttempt: () => attempts.markEvent(),
    markUpdateAvailableEventPending: (attemptId) => attempts.markAvailableEventPending(attemptId),
    markMissingManifestPrereleaseFallbackChecking: () => prereleaseFallback.markChecking(),
    performQuitAndInstall: () => installs.install('after-staging'),
    commitStagedMacInstall: () => installer.commitStagedMacInstall(),
    finishMacStaging: () => macStaging.finish(),
    failMacStaging: (error) => {
      const stagingVersion = macStaging.finish()
      abandonDeferredMacInstall()
      if (stagingVersion !== null && !downloads.handleDownloadErrorEvent(error)) {
        const { current } = status
        if (
          (current.state === 'downloading' && current.version === stagingVersion) ||
          (current.state === 'error' &&
            current.messageCode === 'macStagingTimeout' &&
            current.version === stagingVersion)
        ) {
          status.sendError(errorMessage(error), undefined, error)
        }
      }
      installer.failMacStaging(error)
    },
    isAwaitingMacStaging: () => installer.isAwaitingMacStaging(),
    isMacStagingDeferredToInstall: () => quitTimeInstall.isMacStagingDeferred(),
    shouldAcceptDownloadedUpdate: (version, obsolete) =>
      quitTimeInstall.acceptsDownload(version, obsolete),
    watchMacStaging: (version) => macStaging.start(version),
    shouldDeferMacQuitForInstall: () => settings.installMode === 'interactive',
    recordCompletedUpdateCheck: () => schedule.recordCompletedCheck(),
    restoreReleaseUpdateSource: () => feed.restoreRelease(),
    sendCheckFailureStatus: (message, userInitiated, source, sourceError) =>
      failures.report(message, userInitiated, source, sourceError),
    sendErrorStatus: (failure, userInitiated, sourceError) =>
      status.sendError(failure, userInitiated, sourceError),
    sendStatus: (next) => downloads.publishProgress(next),
    hasActiveDownloadAttempt: () => downloads.hasActiveDownloadAttempt(),
    publishDownloadProgress: (version, percent, transferred) =>
      downloads.publishDownloadProgress(version, percent, transferred),
    handleDownloadErrorEvent: (error) => downloads.handleDownloadErrorEvent(error),
    publishUpdateOffer: (offer, options) => downloads.publishOffer(offer, options),
    scheduleAutomaticUpdateCheck: (delayMs) => schedule.scheduleIn(delayMs),
    shouldSuppressMissingManifestPrereleaseFallbackEvent: (message, error) =>
      prereleaseFallback.consumeSuppressedEvent(message, error),
    suppressMissingManifestPrereleaseFallbackPromiseFailure: (message) =>
      prereleaseFallback.suppressPromiseFailure(message),
    offerAvailableVersion: (version) => available.offer(version),
    clearUserInitiatedCheck: () => check.releaseFromUser()
  }
}
