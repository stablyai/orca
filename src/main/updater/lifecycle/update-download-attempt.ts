import { portableRoot } from '../../portable/portable-package'
import { prestageBunAotRuntimeForUpdate } from '../../bun-runtime/bun-aot-runtime-lifecycle'
import type { UpdateFeed } from '../releases/update-feed'
import type { AvailableUpdate } from './available-update'
import { prepareElectronUpdaterProxySession } from './electron-updater-proxy-session'
import type { TeamUpdateRules } from './team-update-rules'
import { errorMessage } from '../../../shared/errors/error-message'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { isWindowsSignatureCheckUnavailableFailure } from '#shared/updater/updater-windows-signature-check'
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
    token: createDownloadCancellationToken()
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

export function clearAttemptStallTimer(attempt: ActiveDownload): void {
  clearTimeout(attempt.stallTimer ?? undefined)
  attempt.stallTimer = null
}

export function startUpdateTransfer(
  attempt: ActiveDownload,
  {
    feed,
    available,
    teamRules
  }: { feed: UpdateFeed; available: AvailableUpdate; teamRules: TeamUpdateRules },
  isCurrent: () => boolean,
  discard: () => void,
  publish: (update: UpdateStatus, transferred?: number) => void
): Promise<unknown> {
  if (!portableRoot) {
    void prestageBunAotRuntimeForUpdate(attempt.version)
    prepareElectronUpdaterProxySession()
    const updater = feed.autoUpdater()
    return attempt.token ? updater.downloadUpdate(attempt.token) : updater.downloadUpdate()
  }
  return downloadPortable()

  async function downloadPortable(): Promise<void> {
    const { version, token } = attempt
    if (attempt.localBuild) {
      throw new Error('Local installer builds cannot update a portable copy.')
    }
    const controller = new AbortController()
    const cancel = (): void => controller.abort()
    token?.once('cancel', cancel)
    try {
      const { stagePortableUpdate } = await import('../windows-portable/portable-update')
      controller.signal.throwIfAborted()
      await stagePortableUpdate(
        version,
        controller.signal,
        (percent, bytes) => {
          if (isCurrent()) {
            publish({ state: 'downloading', version, percent }, bytes)
          }
        },
        () => {
          if (isCurrent()) {
            clearAttemptStallTimer(attempt)
          }
        }
      )
    } finally {
      token?.off('cancel', cancel)
    }
    if (!isCurrent()) {
      return
    }
    available.endDownload()
    if (available.version !== version || teamRules.hold(version)) {
      discard()
      return
    }
    publish({
      state: 'downloaded',
      version,
      releaseUrl: available.releaseUrl ?? undefined
    })
  }
}
