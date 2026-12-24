import { app, autoUpdater as nativeUpdater } from 'electron'
import { access, constants } from 'node:fs/promises'
import { homedir } from 'node:os'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { isShowingMacStaging } from '../../../shared/updater/update-staging-status'
import { macCoordinationRoot } from '../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { commitServeSupervisorParkOnQuit } from '../lifecycle/serve-supervisor-install-park'
import { prepareThisProcessShipItStaging, shipItRequestPath } from './shipit-leftover-recovery'

const MAC_INSTALL_READY_TIMEOUT_MS = 15000

export function registerMacUpdaterEvents({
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
}: {
  getCurrentStatus: () => UpdateStatus
  hasInstallableDownloadedVersion: () => boolean
  getPendingInstallVersion: () => string
  getKnownReleaseUrl: () => string | undefined
  performQuitAndInstall: () => void | Promise<void>
  commitStagedMacInstall: () => void
  finishMacStaging: () => string | null
  failMacStaging: (error: unknown) => void
  isAwaitingMacStaging: () => boolean
  shouldDeferMacQuitForInstall: () => boolean
  sendStatus: (status: UpdateStatus) => void
}): void {
  if (process.platform === 'darwin') {
    nativeUpdater.on('error', failMacStaging)
    // Restart can reuse an update prepared before a later download cleared readiness.
    nativeUpdater.on('before-quit-for-update', () => {
      macInstallerReady ??= shipItHoldsUpdate ? { version: getPendingInstallVersion() } : null
    })
    nativeUpdater.on('update-downloaded', () => {
      // Interactive staging owns the feed until a native result, even after the UI times out.
      const stagingVersion =
        finishMacStaging() ?? (isAwaitingMacStaging() ? getPendingInstallVersion() : null)
      if (shouldDeferMacQuitForInstall() && stagingVersion === null) {
        return
      }
      // Commit before MacUpdater's later listener calls app.quit.
      commitStagedMacInstall()
      const hasInstallableVersion = hasInstallableDownloadedVersion()
      const readyVersion = (): string => stagingVersion ?? getPendingInstallVersion()
      handleMacInstallerReady(
        stagingVersion,
        hasInstallableVersion,
        performQuitAndInstall,
        (continuesHeldQuit) => {
          sendStatus({
            state: 'downloaded',
            version: readyVersion(),
            releaseUrl: getKnownReleaseUrl(),
            ...(continuesHeldQuit ? { heldQuitContinued: true } : {})
          })
        },
        () => isShowingMacStaging(getCurrentStatus(), readyVersion())
      )
    })
    // will-quit is past every quit veto; prepend so quit teardown sees the commit it must wait for.
    // Squirrel installs whatever it staged once this process exits.
    app.prependListener('will-quit', () => {
      if (shouldDeferMacQuitForInstall() && isMacInstallerReady()) {
        void commitServeSupervisorParkOnQuit(process.execPath, macCoordinationRoot(homedir()))
      }
    })
  }

  // Veto before other listeners start shutting down services.
  app.prependListener('before-quit', (event) => {
    if (!shouldDeferMacQuitForInstall()) {
      return
    }
    // A second quit must not tear down services during install preflight.
    if (macInstallPreflightInProgress) {
      event.preventDefault()
      return
    }
    if (shouldBypassMacInstallGuard()) {
      recordUpdaterLifecycle('macos_before_quit_guard_bypassed')
      return
    }
    if (isMacQuitAndInstallInFlight()) {
      return
    }
    if (
      deferMacQuitUntilInstallerReady(
        getCurrentStatus(),
        hasInstallableDownloadedVersion(),
        getPendingInstallVersion,
        sendStatus,
        'quit'
      )
    ) {
      recordUpdaterLifecycle('macos_before_quit_deferred', {
        version: getPendingInstallVersion()
      })
      event.preventDefault()
    }
  })
}

let macInstallerReady: { version: string | null } | null = null
let shipItHoldsUpdate = false
let macInstallPreflightInProgress = false

export function setMacInstallPreflightInProgress(value: boolean): void {
  macInstallPreflightInProgress = value
  if (value) {
    bypassMacInstallGuardUntilNextAttempt = false
  }
}
// Defer early quit/install requests until Squirrel stages the update, or the update is lost.
let requestedActionAfterSquirrelReady: 'quit' | 'install' | null = null
// The user's ordinary Quit is waiting on this staging attempt; a later Restart upgrades the action but must not erase it.
let ordinaryQuitHeld = false
// Do not re-block the shutdown triggered by quitAndInstall.
let quitAndInstallInFlight = false
// Timeout recovery must allow both quit passes.
let bypassMacInstallGuardUntilNextAttempt = false
let pendingInstallTimeout: ReturnType<typeof setTimeout> | null = null

function clearPendingInstallTimeout(): void {
  if (pendingInstallTimeout) {
    clearTimeout(pendingInstallTimeout)
    pendingInstallTimeout = null
  }
}

export function resetMacInstallState(): void {
  macInstallPreflightInProgress = false
  quitAndInstallInFlight = false
  bypassMacInstallGuardUntilNextAttempt = false
  // A held ordinary Quit ends only on a native staging result or its bounded fallback; JS-side events cannot know Squirrel is done.
  if (!ordinaryQuitHeld) {
    requestedActionAfterSquirrelReady = null
    clearPendingInstallTimeout()
  }
}

/** Squirrel failed staging, so no readiness is coming: retire the held request and its fallback. Returns whether a held ordinary Quit must resume. */
export function retireMacInstallIntentAfterStagingFailure(): boolean {
  const quitWasHeld = ordinaryQuitHeld
  if (requestedActionAfterSquirrelReady === 'install') {
    recordUpdaterLifecycle('macos_deferred_install_retired')
  }
  requestedActionAfterSquirrelReady = null
  ordinaryQuitHeld = false
  clearPendingInstallTimeout()
  return quitWasHeld
}

/** Re-enter normal quit handling once for the Quit the user already asked for; other quit vetoes still run. */
export function resumeHeldMacQuit(): void {
  recordUpdaterLifecycle('macos_deferred_quit_resumed')
  bypassMacInstallGuardUntilNextAttempt = true
  app.quit()
}

export function beginMacUpdateDownload(): void {
  resetMacInstallState()
  macInstallerReady = null
}

export async function prepareRestart(): Promise<void> {
  const shipItRunning = await prepareThisProcessShipItStaging()
  const failure = await access(shipItRequestPath(), constants.R_OK).catch((error) => error)
  shipItHoldsUpdate = shipItRunning === true && failure === undefined
}

export function markMacQuitAndInstallInFlight(): void {
  requestedActionAfterSquirrelReady = null
  ordinaryQuitHeld = false
  quitAndInstallInFlight = true
  bypassMacInstallGuardUntilNextAttempt = false
  clearPendingInstallTimeout()
}

function shouldBypassMacInstallGuard(): boolean {
  return bypassMacInstallGuardUntilNextAttempt
}

export function isMacInstallRequested(): boolean {
  return requestedActionAfterSquirrelReady === 'install'
}

export function isMacQuitAndInstallInFlight(): boolean {
  return quitAndInstallInFlight
}

export function isMacInstallerReady(version?: string): boolean {
  return (
    macInstallerReady !== null && (version === undefined || version === macInstallerReady.version)
  )
}

export function isWaitingForMacInstallerReadiness(
  currentStatus: UpdateStatus,
  hasNewerDownloadedVersion: boolean
): boolean {
  if (process.platform !== 'darwin' || isMacInstallerReady() || !hasNewerDownloadedVersion) {
    return false
  }

  // electron-updater reports completion before Squirrel stages; hold quits until native readiness.
  return currentStatus.state === 'downloading' && currentStatus.percent === 100
}

export function deferMacQuitUntilInstallerReady(
  currentStatus: UpdateStatus,
  hasNewerDownloadedVersion: boolean,
  getPendingInstallVersion: () => string,
  sendStatus: (status: UpdateStatus) => void,
  intent: 'quit' | 'install' = 'install'
): boolean {
  if (!isWaitingForMacInstallerReadiness(currentStatus, hasNewerDownloadedVersion)) {
    return false
  }
  holdMacRequestUntilInstallerReady(intent)
  sendStatus({ state: 'downloading', percent: 100, version: getPendingInstallVersion() })
  return true
}

/** Squirrel still owns staging (on either side of the guidance deadline): a Restart waits for its native result, never starts an install. */
export function holdMacInstallUntilInstallerReady(): void {
  holdMacRequestUntilInstallerReady('install')
}

function holdMacRequestUntilInstallerReady(intent: 'quit' | 'install'): void {
  if (intent === 'install') {
    bypassMacInstallGuardUntilNextAttempt = false
  } else {
    ordinaryQuitHeld = true
  }
  if (intent === 'install' || requestedActionAfterSquirrelReady !== 'install') {
    requestedActionAfterSquirrelReady = intent
  }

  if (pendingInstallTimeout) {
    return
  }

  pendingInstallTimeout = setTimeout(() => {
    pendingInstallTimeout = null
    if (!requestedActionAfterSquirrelReady || quitAndInstallInFlight) {
      return
    }

    recordUpdaterLifecycle(
      'macos_install_guard_timeout',
      { timeoutMs: MAC_INSTALL_READY_TIMEOUT_MS },
      {
        level: 'warn',
        message: `macOS installer was not ready after ${MAC_INSTALL_READY_TIMEOUT_MS}ms; allowing quit without install`
      }
    )
    requestedActionAfterSquirrelReady = null
    ordinaryQuitHeld = false
    // Native readiness may never arrive; let the user quit rather than trapping the app.
    bypassMacInstallGuardUntilNextAttempt = true
    app.quit()
  }, MAC_INSTALL_READY_TIMEOUT_MS)
}

function handleMacInstallerReady(
  version: string | null,
  hasNewerDownloadedVersion: boolean,
  onReadyToInstall: () => void | Promise<void>,
  onReadyToReportDownloaded: (continuesHeldQuit: boolean) => void,
  isStillShowingStaging: () => boolean
): void {
  macInstallerReady = { version }
  clearPendingInstallTimeout()
  const quitWasHeld = ordinaryQuitHeld
  ordinaryQuitHeld = false
  recordUpdaterLifecycle('macos_installer_ready', {
    deferredInstallRequested: requestedActionAfterSquirrelReady === 'install',
    deferredQuitRequested: quitWasHeld,
    hasNewerDownloadedVersion
  })

  if (requestedActionAfterSquirrelReady === 'install' && hasNewerDownloadedVersion) {
    setMacInstallPreflightInProgress(true)
    void Promise.resolve()
      .then(() => onReadyToInstall())
      .catch((error) => {
        requestedActionAfterSquirrelReady = null
        setMacInstallPreflightInProgress(false)
        recordUpdaterLifecycle(
          'macos_deferred_install_handoff_failed',
          { errorType: error instanceof Error ? error.name : typeof error },
          { level: 'warn', message: 'Deferred macOS install handoff failed' }
        )
      })
      .then(() => {
        settleStoppedInstallHandoff(quitWasHeld, onReadyToReportDownloaded, isStillShowingStaging)
      })
    return
  }

  requestedActionAfterSquirrelReady = null
  if (hasNewerDownloadedVersion) {
    // A window can still veto the held Quit; it must then show the ready update. The Quit itself is the
    // continuation, so the status is marked: neither the automatic publisher nor an earlier Update click may install.
    onReadyToReportDownloaded(quitWasHeld)
  }
  if (quitWasHeld) {
    app.quit()
  }
}

/**
 * The upgraded install owns a held Quit from readiness on. Committed, the installer's exit carries it. Stopped before
 * commit, it is declined: once staged, any exit installs the bundle against the refusal, so Orca stays open.
 */
function settleStoppedInstallHandoff(
  quitWasHeld: boolean,
  onReadyToReportDownloaded: (continuesHeldQuit: boolean) => void,
  isStillShowingStaging: () => boolean
): void {
  if (quitAndInstallInFlight) {
    return
  }
  if (quitWasHeld) {
    recordUpdaterLifecycle('macos_held_quit_declined')
  }
  // Refusals show their own card. A stop that published nothing must not leave staging on screen;
  // the marked ready status keeps Restart in the user's hands instead of starting another install.
  if (isStillShowingStaging()) {
    onReadyToReportDownloaded(true)
  }
}
