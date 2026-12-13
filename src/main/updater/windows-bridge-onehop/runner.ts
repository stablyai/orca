import {
  WINDOWS_BRIDGE_ONEHOP_CHECK_WINDOW_DELAY_MS,
  WINDOWS_BRIDGE_ONEHOP_INSTALL_HANDOFF_TIMEOUT_MS,
  WINDOWS_BRIDGE_ONEHOP_MAX_ATTEMPTS,
  WINDOWS_BRIDGE_ONEHOP_TIMEOUT_MS,
  WINDOWS_SIGNING_BRIDGE_FLOOR
} from './config'
import { validateOneHopUpdateInfo } from './feed'
import type { FinishingUpdateWindowHandle } from './finishing-window'
import {
  configureOneHopAutoUpdater,
  errorDetail,
  invokeSilentInstallAndAwaitQuit,
  raceWithSignal
} from './install-handoff'
import { evaluateOneHopEligibility, type WindowsBridgeOneHopOutcome } from './trigger'
import type {
  OneHopCancellationToken,
  OneHopCheckResult,
  OneHopRunnerDeps,
  OneHopRunResult
} from './types'

export type {
  OneHopAutoUpdater,
  OneHopCancellationToken,
  OneHopCheckResult,
  OneHopRunnerDeps,
  OneHopRunResult
} from './types'

export async function runWindowsBridgeOneHop(deps: OneHopRunnerDeps): Promise<OneHopRunResult> {
  const now = deps.now ?? Date.now
  const timeoutMs = deps.timeoutMs ?? WINDOWS_BRIDGE_ONEHOP_TIMEOUT_MS
  const checkWindowDelayMs = deps.checkWindowDelayMs ?? WINDOWS_BRIDGE_ONEHOP_CHECK_WINDOW_DELAY_MS
  const installHandoffTimeoutMs =
    deps.installHandoffTimeoutMs ?? WINDOWS_BRIDGE_ONEHOP_INSTALL_HANDOFF_TIMEOUT_MS
  const validateUpdateInfo = deps.validateUpdateInfo ?? validateOneHopUpdateInfo

  const eligibility = evaluateOneHopEligibility({
    enabled: deps.enabled,
    platform: deps.platform,
    isPackaged: deps.isPackaged,
    isServeMode: deps.isServeMode,
    isOrcadSidecar: deps.isOrcadSidecar,
    currentVersion: deps.currentVersion,
    originVersion: deps.originVersion,
    teamPolicy: deps.teamPolicy,
    automaticUpdateMode: deps.automaticUpdateMode,
    persistedState: await deps.readState(),
    bridgeFloor: deps.bridgeFloor ?? WINDOWS_SIGNING_BRIDGE_FLOOR,
    maxAttempts: deps.maxAttempts ?? WINDOWS_BRIDGE_ONEHOP_MAX_ATTEMPTS
  })
  if (!eligibility.eligible) {
    return { action: 'continue', reason: eligibility.reason }
  }

  const nextAttempts = eligibility.priorAttempts + 1
  const persistOutcome = async (outcome: WindowsBridgeOneHopOutcome): Promise<boolean> =>
    await deps.writeState({
      version: 1,
      bridgeVersion: deps.currentVersion,
      fromVersion: eligibility.fromVersion,
      attempts: nextAttempts,
      lastAttemptAt: now(),
      lastOutcome: outcome
    })

  // Persist the loop guard BEFORE any network or install work; if disk is unwritable, fail open.
  if (!(await persistOutcome('started'))) {
    deps.recordLifecycle?.(
      'windows_bridge_onehop_skipped',
      { reason: 'state-write-failed', fromVersion: eligibility.fromVersion },
      {
        level: 'warn',
        message: 'Skipped Windows bridge one-hop because loop guard could not persist'
      }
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
  let downloadToken: OneHopCancellationToken | null = null
  let finishingWindow: FinishingUpdateWindowHandle | null = null
  const getFinishingWindow = (): FinishingUpdateWindowHandle | null => finishingWindow
  let overallTimer: ReturnType<typeof setTimeout> | null = null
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
  const ensureFinishingWindow = (detail: string, percent: number | null): void => {
    if (!finishingWindow) {
      finishingWindow = deps.createFinishingWindow()
      finishingWindow.onUserClosed(() => abort('user-closed'))
    }
    finishingWindow.setProgress(detail, percent)
    finishingWindow.show()
  }
  const detachAllListeners = (): void => {
    for (const unsubscribe of unsubscribers.splice(0)) {
      try {
        unsubscribe()
      } catch {
        // Ignore teardown listener removal errors.
      }
    }
  }
  const clearTimers = (): void => {
    if (overallTimer) {
      clearTimeout(overallTimer)
      overallTimer = null
    }
    if (checkWindowTimer) {
      clearTimeout(checkWindowTimer)
      checkWindowTimer = null
    }
  }
  const failOpen = async (
    outcome: WindowsBridgeOneHopOutcome,
    extra?: Record<string, string | number | boolean | null>
  ): Promise<OneHopRunResult> => {
    clearTimers()
    detachAllListeners()
    finishingWindow?.closeQuietly()
    finishingWindow = null
    await persistOutcome(outcome)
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
    overallTimer = setTimeout(() => abort('timeout'), timeoutMs)
    overallTimer.unref?.()

    await raceWithSignal(deps.prepareProxy(), controller.signal)
    if (abortReason) {
      return await failOpen(abortReason)
    }
    if (checkWindowDelayMs > 0) {
      checkWindowTimer = setTimeout(() => {
        checkWindowTimer = null
        if (!controller.signal.aborted && !handedOffToInstaller) {
          ensureFinishingWindow('Checking for update…', null)
        }
      }, checkWindowDelayMs)
      checkWindowTimer.unref?.()
    }

    const feed = await raceWithSignal(
      deps.resolveFeed({
        currentVersion: deps.currentVersion,
        teamPolicy: deps.teamPolicy,
        releaseChannelOverride: deps.releaseChannelOverride,
        updateDelayDays: deps.updateDelayDays,
        signal: controller.signal
      }),
      controller.signal
    )
    if (abortReason) {
      return await failOpen(abortReason)
    }
    if (feed.kind === 'no-update') {
      return await failOpen('no-update')
    }
    if (feed.kind === 'unavailable') {
      return await failOpen('offline-or-unavailable', { detail: feed.detail ?? null })
    }

    const autoUpdater = await configureOneHopAutoUpdater(deps, feed.feedUrl, feed.includePrerelease)
    if (autoUpdater.subscribeProxyLogin) {
      unsubscribers.push(autoUpdater.subscribeProxyLogin())
    }
    let installErrorSink: ((message: string) => void) | null = null
    unsubscribers.push(autoUpdater.subscribeError((err) => installErrorSink?.(errorDetail(err))))

    const rawCheckPromise = autoUpdater.checkForUpdates()
    rawCheckPromise.catch(() => {})
    let checkResult: OneHopCheckResult | null
    try {
      checkResult = await raceWithSignal(rawCheckPromise, controller.signal)
    } catch (error) {
      return await failOpen(abortReason ?? 'offline-or-unavailable', { error: errorDetail(error) })
    }
    if (abortReason) {
      return await failOpen(abortReason)
    }
    if (!checkResult?.isUpdateAvailable || !checkResult.updateInfo) {
      return await failOpen('no-update')
    }
    const invalidReason = validateUpdateInfo(checkResult.updateInfo, deps.currentVersion)
    if (invalidReason) {
      return await failOpen('no-update', { detail: invalidReason })
    }
    const targetVersion = checkResult.updateInfo.version

    if (checkWindowTimer) {
      clearTimeout(checkWindowTimer)
      checkWindowTimer = null
    }
    ensureFinishingWindow('Downloading update…', 0)
    unsubscribers.push(
      autoUpdater.subscribeDownloadProgress((rawPercent) => {
        if (controller.signal.aborted || handedOffToInstaller || !Number.isFinite(rawPercent)) {
          return
        }
        finishingWindow?.setProgress(
          'Downloading update…',
          Math.max(0, Math.min(100, Math.round(rawPercent)))
        )
      })
    )

    downloadToken = checkResult.cancellationToken ?? null
    const rawDownloadPromise = autoUpdater.downloadUpdate(downloadToken ?? undefined)
    rawDownloadPromise.catch(() => {})
    try {
      await raceWithSignal(rawDownloadPromise, controller.signal)
    } catch (error) {
      return await failOpen(abortReason ?? 'download-failed', { error: errorDetail(error) })
    }
    if (abortReason) {
      return await failOpen(abortReason)
    }

    clearTimers()
    handedOffToInstaller = true
    getFinishingWindow()?.clearUserClosedListener()
    getFinishingWindow()?.setProgress('Installing update…', null)
    await persistOutcome('installing')

    const handoff = await invokeSilentInstallAndAwaitQuit(
      deps,
      autoUpdater,
      installHandoffTimeoutMs,
      (sink) => {
        installErrorSink = sink
      }
    )
    if (!handoff.committed) {
      handedOffToInstaller = false
      deps.disarmExitWatchdog()
      deps.setStartupUpdateInstallInProgress(false)
      return await failOpen('install-failed', { error: handoff.error })
    }

    detachAllListeners()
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
