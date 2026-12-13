import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import type { ElectronAutoUpdater } from '../electron-updater-loader'
import type { ResolvedDefaultReleaseFeed } from '../releases/resolve-default-release-feed'
import type { TeamUpdatePolicy } from '../releases/updater-release-policy'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'
import {
  errorDetail,
  raceWithSignal,
  WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS,
  WINDOWS_BRIDGE_ONEHOP_CHECK_WINDOW_DELAY_MS,
  WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_TIMEOUT_MS,
  WINDOWS_BRIDGE_ONEHOP_INSTALL_HANDOFF_TIMEOUT_MS
} from './config'
import type { FinishingUpdateWindowHandle } from './finishing-window'
import {
  evaluateOneHopEligibility,
  invokeInstallAndAwaitQuit,
  validateOneHopUpdateInfo,
  type DefaultOneHopCancellationToken,
  type OneHopAutoUpdater,
  type OneHopProxyLoginListener,
  type OneHopRunResult,
  type WindowsBridgeOneHopOutcome,
  type WindowsBridgeOneHopState
} from './trigger'

export type { OneHopAutoUpdater, OneHopRunResult, WindowsBridgeOneHopOutcome } from './trigger'

export type OneHopRunnerDeps<
  TToken extends { cancel: () => void } = DefaultOneHopCancellationToken
> = {
  arch: string
  isOrcadSidecar: boolean
  currentVersion: string
  originVersion: string | null
  teamPolicy?: TeamUpdatePolicy
  automaticUpdateMode: AutomaticUpdateMode
  readState: () => WindowsBridgeOneHopState | null | Promise<WindowsBridgeOneHopState | null>
  writeState: (state: WindowsBridgeOneHopState) => boolean | Promise<boolean>
  prepareProxy: () => Promise<void>
  resolveFeed: (signal: AbortSignal) => Promise<ResolvedDefaultReleaseFeed>
  loadAutoUpdater: () => OneHopAutoUpdater<TToken>
  createUpdaterLogger: () => ElectronAutoUpdater['logger']
  resolveInstallDirectory: () => string | undefined
  createFinishingWindow: () => FinishingUpdateWindowHandle
  setStartupUpdateInstallInProgress: (active: boolean) => void
  armExitWatchdog: () => void
  disarmExitWatchdog: () => void
  subscribeBeforeQuit: (listener: () => void) => () => void
  onProxyLogin?: OneHopProxyLoginListener
  recordLifecycle?: (
    event: string,
    data?: Record<string, string | number | boolean | null>,
    options?: { level?: 'info' | 'warn' | 'error'; message?: string }
  ) => void
  checkTimeoutMs?: number
  downloadTimeoutMs?: number
  checkWindowDelayMs?: number
  installHandoffTimeoutMs?: number
}

export async function runWindowsBridgeOneHop<
  TToken extends { cancel: () => void } = DefaultOneHopCancellationToken
>(deps: OneHopRunnerDeps<TToken>): Promise<OneHopRunResult> {
  const checkTimeoutMs = deps.checkTimeoutMs ?? WINDOWS_BRIDGE_ONEHOP_CHECK_TIMEOUT_MS
  const downloadTimeoutMs = deps.downloadTimeoutMs ?? WINDOWS_BRIDGE_ONEHOP_DOWNLOAD_TIMEOUT_MS
  const checkWindowDelayMs = deps.checkWindowDelayMs ?? WINDOWS_BRIDGE_ONEHOP_CHECK_WINDOW_DELAY_MS
  const installHandoffTimeoutMs =
    deps.installHandoffTimeoutMs ?? WINDOWS_BRIDGE_ONEHOP_INSTALL_HANDOFF_TIMEOUT_MS

  const eligibility = evaluateOneHopEligibility({
    isOrcadSidecar: deps.isOrcadSidecar,
    currentVersion: deps.currentVersion,
    originVersion: deps.originVersion,
    teamPolicy: deps.teamPolicy,
    automaticUpdateMode: deps.automaticUpdateMode,
    persistedState: await deps.readState()
  })
  if (!eligibility.eligible) {
    return { action: 'continue', reason: eligibility.reason }
  }

  const nextAttempts = eligibility.priorAttempts + 1
  // Persist the loop guard BEFORE any network or install work; if disk is unwritable, fail open.
  if (!(await deps.writeState({ bridgeVersion: deps.currentVersion, attempts: nextAttempts }))) {
    deps.recordLifecycle?.(
      'windows_bridge_onehop_skipped',
      { reason: 'state-write-failed', fromVersion: eligibility.fromVersion },
      { level: 'warn', message: 'Skipped Windows bridge one-hop because loop guard could not save' }
    )
    return { action: 'continue', reason: 'state-write-failed' }
  }
  deps.recordLifecycle?.('windows_bridge_onehop_started', {
    fromVersion: eligibility.fromVersion,
    bridgeVersion: deps.currentVersion,
    attempt: nextAttempts
  })

  const controller = new AbortController()
  let abortReason: 'timeout' | 'user-closed' | null = null
  let downloadToken: { cancel: () => void } | null = null
  let finishingWindow: FinishingUpdateWindowHandle | null = null
  const getFinishingWindow = (): FinishingUpdateWindowHandle | null => finishingWindow
  let phaseTimer: ReturnType<typeof setTimeout> | null = null
  let checkWindowTimer: ReturnType<typeof setTimeout> | null = null
  const unsubscribers: (() => void)[] = []
  let handedOffToInstaller = false

  const abort = (reason: 'timeout' | 'user-closed'): void => {
    if (abortReason !== null) {
      return
    }
    abortReason = reason
    controller.abort()
    try {
      downloadToken?.cancel()
    } catch {
      // Best-effort download cancellation.
    }
  }
  const armPhaseTimer = (ms: number): void => {
    if (phaseTimer) {
      clearTimeout(phaseTimer)
    }
    phaseTimer = setTimeout(() => abort('timeout'), ms)
    phaseTimer.unref?.()
  }
  const clearTimers = (): void => {
    clearTimeout(phaseTimer ?? undefined)
    clearTimeout(checkWindowTimer ?? undefined)
    phaseTimer = null
    checkWindowTimer = null
  }
  const ensureFinishingWindow = (detail: string, percent: number | null): void => {
    if (!finishingWindow) {
      finishingWindow = deps.createFinishingWindow()
      finishingWindow.onUserClosed(() => abort('user-closed'))
    }
    finishingWindow.setProgress(detail, percent)
    finishingWindow.show()
  }
  const detachListeners = (): void => {
    for (const unsubscribe of unsubscribers.splice(0)) {
      try {
        unsubscribe()
      } catch {}
    }
  }
  const failOpen = (
    outcome: WindowsBridgeOneHopOutcome,
    extra?: Record<string, string | number | boolean | null>
  ): OneHopRunResult => {
    clearTimers()
    detachListeners()
    finishingWindow?.closeQuietly()
    finishingWindow = null
    deps.recordLifecycle?.(
      'windows_bridge_onehop_failed_open',
      {
        outcome,
        fromVersion: eligibility.fromVersion,
        bridgeVersion: deps.currentVersion,
        ...extra
      },
      {
        level: outcome === 'no-update' ? 'info' : 'warn',
        message: `Windows bridge one-hop fell open (${outcome}); continuing normal startup`
      }
    )
    return { action: 'continue', reason: outcome }
  }

  try {
    armPhaseTimer(checkTimeoutMs)
    await raceWithSignal(deps.prepareProxy(), controller.signal)
    if (abortReason) {
      return failOpen(abortReason)
    }
    if (checkWindowDelayMs > 0) {
      checkWindowTimer = setTimeout(() => {
        checkWindowTimer = null
        if (!controller.signal.aborted && !handedOffToInstaller) {
          ensureFinishingWindow('Checking for update, please wait...', null)
        }
      }, checkWindowDelayMs)
      checkWindowTimer.unref?.()
    }

    let feed: ResolvedDefaultReleaseFeed
    try {
      feed = await raceWithSignal(deps.resolveFeed(controller.signal), controller.signal)
    } catch (error) {
      return failOpen(abortReason ?? 'offline-or-unavailable', { error: errorDetail(error) })
    }
    if (abortReason || feed.kind !== 'ready') {
      return failOpen(
        abortReason ?? (feed.kind === 'not-available' ? 'no-update' : 'offline-or-unavailable')
      )
    }

    const updater = deps.loadAutoUpdater()
    const installDirectory = deps.resolveInstallDirectory()
    Object.assign(updater, {
      autoDownload: false,
      allowDowngrade: false,
      disableDifferentialDownload: false,
      autoInstallOnAppQuit: false,
      autoRunAppAfterInstall: true,
      allowPrerelease: feed.includePrerelease,
      logger: deps.createUpdaterLogger(),
      ...(installDirectory ? { installDirectory } : {})
    })
    // Security: never override verifyUpdateCodeSignature; electron-updater's Authenticode check stays enforced.
    updater.setFeedURL(
      getGenericUpdateFeedOptions(feed.url, { platform: 'win32', arch: deps.arch })
    )
    if (deps.onProxyLogin) {
      const loginHandler = deps.onProxyLogin
      updater.on('login', loginHandler)
      unsubscribers.push(() => updater.off('login', loginHandler))
    }
    let installErrorSink: ((message: string) => void) | null = null
    const errorHandler = (err: Error): void => installErrorSink?.(errorDetail(err))
    updater.on('error', errorHandler)
    unsubscribers.push(() => updater.off('error', errorHandler))

    const rawCheck = updater.checkForUpdates()
    rawCheck.catch(() => {})
    let checkResult: Awaited<ReturnType<OneHopAutoUpdater<TToken>['checkForUpdates']>>
    try {
      checkResult = await raceWithSignal(rawCheck, controller.signal)
    } catch (error) {
      return failOpen(abortReason ?? 'offline-or-unavailable', { error: errorDetail(error) })
    }
    if (abortReason) {
      return failOpen(abortReason)
    }
    if (!checkResult?.isUpdateAvailable || !checkResult.updateInfo) {
      return failOpen('no-update')
    }
    const invalidReason = validateOneHopUpdateInfo(
      checkResult.updateInfo,
      deps.currentVersion,
      deps.teamPolicy,
      feed.tags
    )
    if (invalidReason) {
      return failOpen('no-update', { detail: invalidReason })
    }
    const targetVersion = checkResult.updateInfo.version

    clearTimers()
    armPhaseTimer(downloadTimeoutMs)
    ensureFinishingWindow('Downloading update, please wait...', null)
    const progressHandler = (progress: { percent: number; total?: number }): void => {
      if (
        !controller.signal.aborted &&
        !handedOffToInstaller &&
        Number.isFinite(progress.percent)
      ) {
        const hasKnownTotal = progress.total === undefined || progress.total > 0
        finishingWindow?.setProgress(
          'Downloading update, please wait...',
          hasKnownTotal ? Math.max(0, Math.min(100, Math.round(progress.percent))) : null
        )
      }
    }
    updater.on('download-progress', progressHandler)
    unsubscribers.push(() => updater.off('download-progress', progressHandler))

    downloadToken = checkResult.cancellationToken ?? null
    const rawDownload = updater.downloadUpdate(checkResult.cancellationToken)
    rawDownload.catch(() => {})
    try {
      await raceWithSignal(rawDownload, controller.signal)
    } catch (error) {
      return failOpen(abortReason ?? 'download-failed', { error: errorDetail(error) })
    }
    if (abortReason) {
      return failOpen(abortReason)
    }

    clearTimers()
    handedOffToInstaller = true
    getFinishingWindow()?.clearUserClosedListener()
    getFinishingWindow()?.setProgress('Installing… Orca will reopen in a moment', null)
    const handoff = await invokeInstallAndAwaitQuit(
      updater,
      deps,
      installHandoffTimeoutMs,
      (sink) => {
        installErrorSink = sink
      }
    )
    if (!handoff.committed) {
      handedOffToInstaller = false
      deps.disarmExitWatchdog()
      deps.setStartupUpdateInstallInProgress(false)
      return failOpen('install-failed', { error: handoff.error })
    }

    detachListeners()
    getFinishingWindow()?.closeQuietly()
    finishingWindow = null
    deps.recordLifecycle?.('windows_bridge_onehop_installing', {
      fromVersion: eligibility.fromVersion,
      bridgeVersion: deps.currentVersion,
      targetVersion
    })
    return { action: 'installing', targetVersion }
  } catch (error) {
    handedOffToInstaller = false
    deps.disarmExitWatchdog()
    deps.setStartupUpdateInstallInProgress(false)
    return failOpen(abortReason ?? 'error', { error: errorDetail(error) })
  }
}
