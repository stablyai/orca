import type { UpdateStatus } from '../../shared/updater/update-status-types'
import type { UpdaterCodedMessage } from '../../shared/updater/updater-failure-copy'
import type { ElectronAutoUpdater } from './electron-updater-loader'
import type { DownloadStatusOptions } from './lifecycle/updater-state'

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
  ignoreJsFailureDuringMacStaging: () => boolean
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
  sendErrorStatus: (failure: string | UpdaterCodedMessage, userInitiated?: boolean) => void
  sendStatus: (status: UpdateStatus, options?: DownloadStatusOptions) => void
  publishUpdateOffer: (
    status: UpdateStatus,
    options: { eligible: boolean; backgroundCheck: boolean }
  ) => void
  scheduleAutomaticUpdateCheck: (delayMs: number) => void
  shouldSuppressMissingManifestPrereleaseFallbackEvent: (message: string, error: unknown) => boolean
  suppressMissingManifestPrereleaseFallbackPromiseFailure: (message: string) => void
  setAvailableReleaseUrl: (releaseUrl: string | null) => void
  setAvailableVersion: (version: string | null) => void
  setUserInitiatedCheck: (value: boolean) => void
}
