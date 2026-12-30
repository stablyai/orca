import { app } from 'electron'
import { errorMessage } from '../../../shared/errors/error-message'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
import { isWindowsSignatureCheckUnavailableFailure } from '#shared/updater/updater-windows-signature-check'
import type { UpdateCheckRun } from '../checks/update-check-run'
import type { UpdateCheckSchedule } from '../checks/update-check-schedule'
import type { ElectronAutoUpdater } from '../electron-updater-loader'
import type { InstallHandoff } from '../install/install-handoff'
import type { InstallPreparation } from '../install/install-preparation'
import type { InstallRequests } from '../install/install-requests'
import type { MacStagingWatch } from '../install/mac-staging-watch'
import type { QuitTimeInstall } from '../install/quit-time-install'
import type { RequiredTeamRestart } from '../install/required-team-restart'
import {
  resolveLinuxPackageDownloadedStatusAsync,
  shouldIgnoreDownloadedUpdateEvent
} from '../linux-package/linux-package-downloaded-status'
import {
  clearTrackedLinuxPackageArtifact,
  prepareLinuxPackageCacheForDownload,
  type VerifiedReadOnlyLinuxPackageReuse
} from '../linux-package/linux-package-update-recovery'
import type { UpdateFeed } from '../releases/update-feed'
import { compareVersions } from '../releases/updater-fallback'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import type { AvailableUpdate } from './available-update'
import type { TeamUpdateRules } from './team-update-rules'
import type { UpdateStatusPublisher } from './update-status-publisher'
import type { UpdaterSettings } from './updater-settings'
import {
  createDownloadCancellationToken,
  recordUpdaterOutcome,
  type DownloadCancellationToken
} from './updater-state'

export type ActiveDownload = {
  id: number
  version: string
  automatic: boolean
  required: boolean
  localBuild: boolean
  pinnedBuild: boolean
  waitingForPriorTransfer: boolean
  lastTransferred: number
  lastPercent: number
  stallTimer: ReturnType<typeof setTimeout> | null
  token: DownloadCancellationToken
  abortController: AbortController
}

export function createActiveDownload(params: {
  id: number
  version: string
  automatic: boolean
  required: boolean
  localBuild: boolean
  pinnedBuild: boolean
  waitingForPriorTransfer: boolean
}): ActiveDownload {
  return {
    ...params,
    lastTransferred: 0,
    lastPercent: 0,
    stallTimer: null,
    token: createDownloadCancellationToken(),
    abortController: new AbortController()
  }
}

type DownloadOutcome = Parameters<typeof recordUpdaterOutcome>[0]

export function recordDownloadOutcome(
  automatic: boolean,
  required: boolean,
  result: DownloadOutcome['result'],
  reason: DownloadOutcome['reason']
): void {
  const trigger = required ? 'team' : automatic ? 'background' : 'manual'
  recordUpdaterOutcome({ stage: 'download', trigger, result, reason })
}

export function classifyDownloadError(err: unknown): {
  message: string
  reason: 'signature_check_blocked' | 'download_error'
} {
  const message = errorMessage(err)
  const reason = isWindowsSignatureCheckUnavailableFailure(message)
    ? 'signature_check_blocked'
    : 'download_error'
  return { message, reason }
}

/** Validates a downloading status event against the active attempt and reports timer action. */
export function evaluateDownloadingProgress(
  attempt: ActiveDownload | null,
  download: Extract<UpdateStatus, { state: 'downloading' }>,
  macStagingActive: boolean,
  transferred?: number
): 'reject' | 'clear-timer' | 'arm-timer' | 'keep' {
  if (macStagingActive && transferred === undefined) {
    return attempt ? 'clear-timer' : 'keep'
  }
  if (
    !attempt ||
    attempt.waitingForPriorTransfer ||
    attempt.version !== download.version ||
    (transferred !== undefined &&
      (!Number.isFinite(transferred) || transferred < 0 || transferred === attempt.lastTransferred))
  ) {
    return 'reject'
  }
  const reset = transferred !== undefined && transferred < attempt.lastTransferred
  const advanced =
    transferred !== undefined ? transferred > 0 : download.percent > attempt.lastPercent
  if (transferred !== undefined) {
    attempt.lastTransferred = transferred
  }
  attempt.lastPercent = reset ? download.percent : Math.max(attempt.lastPercent, download.percent)
  if (macStagingActive) {
    return 'clear-timer'
  }
  return advanced ? 'arm-timer' : 'keep'
}

export type UpdateDownloadsCollaborators = {
  settings: Pick<UpdaterSettings, 'isAutomaticDownloadAndInstallEnabled'>
  feed: UpdateFeed
  available: AvailableUpdate
  check: Pick<UpdateCheckRun, 'launchPending' | 'queuedUserCheck' | 'endLaunch'>
  status: UpdateStatusPublisher
  schedule: Pick<UpdateCheckSchedule, 'scheduleIn'>
  teamRules: TeamUpdateRules
  quitTimeInstall: QuitTimeInstall
  requiredRestart: Pick<RequiredTeamRestart, 'publishDownload'>
  macStaging: Pick<MacStagingWatch, 'finish' | 'version'>
  handoff: Pick<InstallHandoff, 'isAdmitted' | 'isRequested'>
  preparation: Pick<InstallPreparation, 'deferUnsupervisedServe'>
  installs: Pick<InstallRequests, 'request'>
  recheck: (options?: UpdateCheckOptions) => void
}

export type VerifiedReadOnlyLinuxReuseHost = {
  updater: Pick<
    UpdateDownloadsCollaborators,
    'available' | 'check' | 'feed' | 'status' | 'teamRules'
  >
  clearAttempt: () => void
  publishProgress: (status: UpdateStatus) => void
}

async function completeVerifiedReadOnlyLinuxReuse(
  attempt: ActiveDownload,
  reuse: VerifiedReadOnlyLinuxPackageReuse,
  isActive: () => boolean,
  host: VerifiedReadOnlyLinuxReuseHost
): Promise<void> {
  if (!isActive() || attempt.abortController.signal.aborted) {
    return
  }
  if (reuse.version !== attempt.version) {
    throw new Error('Verified cached update package version did not match the active download.')
  }
  const { available, check, feed, status, teamRules } = host.updater
  const obsolete = shouldIgnoreDownloadedUpdateEvent(
    status.current,
    reuse.version,
    status.pendingInstallVersion()
  )
  if (obsolete || teamRules.hold(reuse.version)) {
    host.clearAttempt()
    return
  }
  check.endLaunch()
  if (
    feed.source !== 'local' &&
    !feed.isPinnedBuild &&
    compareVersions(reuse.version, app.getVersion()) <= 0
  ) {
    available.clear()
    clearTrackedLinuxPackageArtifact()
    host.publishProgress({ state: 'not-available' })
    return
  }
  recordUpdaterLifecycle('update_downloaded', {
    version: reuse.version,
    macInstallerReady: true
  })
  const stillActive = (): boolean => isActive() && !attempt.abortController.signal.aborted
  const linuxPackageStatus = await resolveLinuxPackageDownloadedStatusAsync(
    {
      version: reuse.version,
      downloadedFile: reuse.downloadedFile,
      files: [{ url: encodeURIComponent(reuse.fileName), sha512: reuse.sha512 }]
    },
    stillActive
  )
  if (!stillActive()) {
    return
  }
  if (!linuxPackageStatus) {
    throw new Error('Could not complete verified read-only Linux package reuse.')
  }
  host.publishProgress(linuxPackageStatus)
}

export async function runNativeDownload(
  updater: Pick<ElectronAutoUpdater, 'downloadUpdate'>,
  attempt: ActiveDownload,
  isActive: () => boolean,
  reuseHost?: VerifiedReadOnlyLinuxReuseHost
): Promise<void> {
  if (process.platform === 'linux') {
    const preparation = await prepareLinuxPackageCacheForDownload(attempt.version, updater, {
      signal: attempt.abortController.signal
    })
    if (!isActive() || attempt.abortController.signal.aborted || preparation.kind === 'aborted') {
      return
    }
    if (preparation.kind === 'verified-readonly-reuse') {
      if (!reuseHost) {
        throw new Error(
          'Updater cache directory alias cannot be reused safely without a reuse handler.'
        )
      }
      await completeVerifiedReadOnlyLinuxReuse(attempt, preparation, isActive, reuseHost)
      return
    }
  }
  await (attempt.token ? updater.downloadUpdate(attempt.token) : updater.downloadUpdate())
}
