import { errorMessage } from '../../../shared/errors/error-message'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { isWindowsSignatureCheckUnavailableFailure } from '#shared/updater/updater-windows-signature-check'
import type { ElectronAutoUpdater } from '../electron-updater-loader'
import { prepareLinuxPackageCacheForDownload } from '../linux-package/linux-package-update-recovery'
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

export async function runNativeDownload(
  updater: Pick<ElectronAutoUpdater, 'downloadUpdate'>,
  attempt: ActiveDownload,
  isActive: () => boolean
): Promise<void> {
  if (process.platform === 'linux') {
    await prepareLinuxPackageCacheForDownload(attempt.version, updater, {
      signal: attempt.abortController.signal
    })
    if (!isActive() || attempt.abortController.signal.aborted) {
      return
    }
  }
  await (attempt.token ? updater.downloadUpdate(attempt.token) : updater.downloadUpdate())
}
