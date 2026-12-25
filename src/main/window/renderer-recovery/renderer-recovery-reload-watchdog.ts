import { app } from 'electron'

import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { mainWindowLoadErrorCode } from './main-window-load-error-code'
import type {
  RecoveryPromptSubject,
  RecoveryReload,
  RecoveryReloadMilestone,
  RecoveryReloadSeed,
  RecoveryReloadTrigger,
  ReloadWatchdogOptions,
  RendererRecoveryReloadWatchdog
} from './renderer-recovery-reload-contracts'

export type * from './renderer-recovery-reload-contracts'

// Field recoveries took up to 30.4s; allow 45s before retrying a load with no document.
export const RENDERER_RECOVERY_LOAD_TIMEOUT_MS = 45_000
// Vite cold starts need a longer budget than packaged files.
export const RENDERER_RECOVERY_DEV_LOAD_TIMEOUT_MS = 180_000
// Retry once before handing recovery back to the user.
const RENDERER_RECOVERY_LOAD_ATTEMPTS = 2
// Windows reported launch failure up to 187 ms after loadFile rejected.
const WINDOWS_LAUNCH_FAILURE_GRACE_MS = 200
// On macOS loadFile can reject with PID 0 a few ms before render-process-gone.
const MAC_RENDERER_EXIT_GRACE_MS = 50
// The normal recovery timer fires in 250 ms. Recheck if it was cancelled without a new load.
const MAC_RECOVERY_RECHECK_MS = 500
// Milestones may extend the budget, but cannot postpone the prompt indefinitely.
const RENDERER_RECOVERY_LOAD_CAP_FACTOR = 2

const MILESTONE_RANK: Record<RecoveryReloadMilestone, number> = {
  none: 0,
  committed: 1,
  'dom-ready': 2
}

function isWindowsLaunch(reload: RecoveryReload): boolean {
  return process.platform === 'win32' && reload.details.reason === 'launch-failed'
}

/** Bounds stalled recovery reloads while still observing success after escalation. */
export function createRendererRecoveryReloadWatchdog(
  args: ReloadWatchdogOptions
): RendererRecoveryReloadWatchdog {
  const { isRecoveryPending, canRetryLaunch, isWindowClosing } = args
  const { mainWindow, opts, reloadMainWindow, rendererWebContentsId } = args
  // Cache before teardown: accessing a destroyed window's webContents throws.
  const rendererWebContents = mainWindow.webContents
  let inFlight: RecoveryReload | null = null
  // Retain timed-out loads so a late success can disarm the prompt's Reload.
  let latest: RecoveryReload | null = null
  // Keep one prompt until answered; native message boxes cannot be dismissed programmatically.
  let prompt: RecoveryPromptSubject | null = null
  let documentLanded = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
      rendererWebContents.off?.('did-start-navigation', onRetryNavigation)
    }
  }
  // Match loadMainWindow's dev/prod branch.
  const timeoutMs = (): number =>
    !app.isPackaged && process.env.ELECTRON_RENDERER_URL
      ? RENDERER_RECOVERY_DEV_LOAD_TIMEOUT_MS
      : RENDERER_RECOVERY_LOAD_TIMEOUT_MS

  const armTimer = (reload: RecoveryReload): void => {
    clearTimer()
    reload.progressedSinceArm = false
    timer = setTimeout(
      () => onBudgetExpired(reload),
      Math.max(0, Math.min(timeoutMs(), reload.capAt - Date.now()))
    )
    timer.unref?.()
  }

  const armMacCheck = (check: () => void, ms: number): void => {
    timer = setTimeout(check, ms)
    timer.unref?.()
  }

  const onBudgetExpired = (reload: RecoveryReload): void => {
    if (inFlight !== reload) {
      return
    }
    // Give a progressing load the remaining budget instead of restarting it cold.
    if (reload.progressedSinceArm && Date.now() < reload.capAt) {
      armTimer(reload)
      return
    }
    // A veto can leave the replacement load running after its original timeout.
    if (reload.macRecovery && isClosing() && !isRecoveryTargetGone()) {
      armMacCheck(() => onBudgetExpired(reload), MAC_RECOVERY_RECHECK_MS)
      return
    }
    fail(reload)
  }

  const start = (seed: RecoveryReloadSeed, trigger: RecoveryReloadTrigger): void => {
    const issuedAt = Date.now()
    const reload: RecoveryReload = {
      ...seed,
      issuedAt,
      capAt: issuedAt + timeoutMs() * RENDERER_RECOVERY_LOAD_CAP_FACTOR,
      milestone: 'none',
      progressedSinceArm: false,
      superseded: false
    }
    // Defer once per failed chain. Slow repeat exits can fall outside the crash breaker's window.
    if (trigger === 'automatic' && latest?.macRecovery) {
      reload.macRecovery = 'followup'
    }
    inFlight = reload
    latest = reload
    documentLanded = false
    // Preserve live PTYs until renderer session restore (#5787).
    opts?.onBeforeRecoveryReload?.(mainWindow.webContents.id, trigger)
    // Only this load's promise distinguishes success from stale events and error pages.
    reloadMainWindow({
      onLoaded: () => settleLoaded(reload),
      onError: (error) => onLoadRejected(reload, mainWindowLoadErrorCode(error))
    })
    armTimer(reload)
  }

  const settleLoaded = (reload: RecoveryReload): void => {
    // A replaced attempt's promise may resolve on the replacement document.
    if (reload !== latest) {
      return
    }
    latest = null
    documentLanded = true
    if (reload === inFlight) {
      inFlight = null
      clearTimer()
    }
    opts?.onRecoveryReloadOutcome?.({
      status: 'loaded',
      attempt: reload.attempt,
      elapsedMs: Math.max(0, Date.now() - reload.issuedAt),
      // Record late recovery even if the prompt has already appeared.
      ...(prompt ? { afterPrompt: true } : {}),
      // Replacement timings must be excluded from recovery-load budget analysis.
      ...(reload.superseded ? { superseded: true } : {})
    })
  }

  // ERR_ABORTED transfers ownership to a replacement; the cap still bounds a silent replacement.
  const onLoadRejected = (reload: RecoveryReload, errorCode: string): void => {
    if (errorCode !== 'ERR_ABORTED') {
      fail(reload, errorCode)
      return
    }
    if (latest !== reload) {
      return
    }
    reload.superseded = true
    if (inFlight === reload) {
      armTimer(reload)
    }
  }

  const retryFrom = ({ details, recentRecoveryCount }: RecoveryPromptSubject): void => {
    prompt = null
    // A late recovery makes the prompt's Reload unnecessary.
    if (documentLanded) {
      return
    }
    start({ attempt: 1, details, recentRecoveryCount }, 'manual-retry')
  }

  const escalate: RendererRecoveryReloadWatchdog['escalate'] = (subject, cause, lowCommit) => {
    // A new crash invalidates any document that landed while the prompt was open.
    documentLanded = false
    if (prompt) {
      return
    }
    prompt = subject
    opts?.onRendererRecoveryExhausted?.({
      details: subject.details,
      webContentsId: rendererWebContentsId,
      recentRecoveryCount: subject.recentRecoveryCount,
      cause,
      ...(lowCommit ? { lowCommit } : {}),
      // Watch manual retries too, so another stall can offer recovery again.
      retry: () => retryFrom(subject)
    })
  }

  const isClosing = (): boolean => isWindowClosing() || opts?.getIsQuitting?.() === true
  const isRecoveryTargetGone = (): boolean =>
    mainWindow.isDestroyed() || rendererWebContents.isDestroyed() || isSystemSessionEnding()
  const isStopping = (): boolean =>
    isClosing() || mainWindow.isDestroyed() || isSystemSessionEnding()

  // A native reload during the grace period takes over the existing watchdog budget.
  const onRetryNavigation = (
    event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (!event.isMainFrame || event.isSameDocument || inFlight || !latest) {
      return
    }
    latest.superseded = true
    inFlight = latest
    armTimer(latest)
  }

  const retryBlocked = (reload: RecoveryReload): boolean =>
    prompt !== null || isRecoveryPending() || (isWindowsLaunch(reload) && !canRetryLaunch())

  const waitForMacRecovery = (reload: RecoveryReload): void => {
    reload.macRecovery = 'waiting'
    rendererWebContents.on('did-start-navigation', onRetryNavigation)
    const check = (): void => {
      if (latest !== reload || isRecoveryTargetGone() || prompt) {
        clearTimer()
        return
      }
      // A vetoed quit can queue a fresh recovery even after the original deadline.
      const closing = isClosing()
      const now = Date.now()
      if (closing) {
        reload.capAt = now + timeoutMs() * RENDERER_RECOVERY_LOAD_CAP_FACTOR
      }
      const remaining = reload.capAt - now
      if (remaining > 0 && (closing || isRecoveryPending() || opts?.isRendererRecoveryHeld?.())) {
        armMacCheck(check, Math.min(MAC_RECOVERY_RECHECK_MS, remaining))
        return
      }
      clearTimer()
      escalate(reload, 'reload-stalled')
    }
    armMacCheck(check, Math.min(MAC_RENDERER_EXIT_GRACE_MS, Math.max(0, reload.capAt - Date.now())))
  }

  const fail = (reload: RecoveryReload, errorCode?: string): void => {
    if (inFlight !== reload || isStopping()) {
      return
    }
    inFlight = null
    clearTimer()
    opts?.onRecoveryReloadOutcome?.({
      status: errorCode === undefined ? 'timeout' : 'failed',
      attempt: reload.attempt,
      // Wall-clock changes must not produce negative diagnostic durations.
      elapsedMs: Math.max(0, Date.now() - reload.issuedAt),
      progress: reload.milestone,
      ...(errorCode === undefined ? {} : { errorCode })
    })
    // A replacement's error page can cancel queued recovery. Watch for the next native reload.
    if (reload.macRecovery === 'waiting' && errorCode !== undefined && !prompt) {
      waitForMacRecovery(reload)
      return
    }
    if (retryBlocked(reload)) {
      return
    }
    // Restart only loads with no document; preserve progress until the user chooses Reload.
    if (reload.attempt < RENDERER_RECOVERY_LOAD_ATTEMPTS && reload.milestone === 'none') {
      const retry = (): void => start({ ...reload, attempt: reload.attempt + 1 }, 'automatic')
      if (isWindowsLaunch(reload) && errorCode === 'ERR_FAILED') {
        rendererWebContents.on('did-start-navigation', onRetryNavigation)
        timer = setTimeout(() => {
          clearTimer()
          if (latest === reload && !isStopping() && !retryBlocked(reload)) {
            retry()
          }
        }, WINDOWS_LAUNCH_FAILURE_GRACE_MS)
        timer.unref?.()
      } else {
        retry()
      }
      return
    }
    if (
      process.platform === 'darwin' &&
      !reload.macRecovery &&
      reload.milestone === 'committed' &&
      errorCode === 'ERR_FAILED' &&
      !rendererWebContents.isDestroyed() &&
      rendererWebContents.getOSProcessId() === 0
    ) {
      waitForMacRecovery(reload)
      return
    }
    escalate(reload, 'reload-stalled')
  }

  // Commit and DOM-ready distinguish a blank load from a document still loading.
  const observeMilestone = (milestone: RecoveryReloadMilestone) => (): void => {
    if (!inFlight || MILESTONE_RANK[milestone] <= MILESTONE_RANK[inFlight.milestone]) {
      return
    }
    inFlight.milestone = milestone
    inFlight.progressedSinceArm = true
  }
  const onDidNavigate = observeMilestone('committed')
  const onDomReady = observeMilestone('dom-ready')
  const onDidFailLoad = (
    _event: Electron.Event,
    errorCode: number,
    errorDescription: string,
    _validatedURL: string,
    isMainFrame: boolean
  ): void => {
    if (!isMainFrame || errorCode === -3 || !latest?.superseded) {
      return
    }
    // Error documents also finish loading; only a successful replacement may settle an aborted attempt.
    latest.superseded = false
    documentLanded = false
    fail(latest, mainWindowLoadErrorCode(new Error(errorDescription)))
  }
  rendererWebContents.on('did-navigate', onDidNavigate)
  rendererWebContents.on('dom-ready', onDomReady)
  rendererWebContents.on('did-fail-load', onDidFailLoad)

  return {
    issue: (details, recentRecoveryCount, trigger = 'automatic') =>
      start({ attempt: 1, details, recentRecoveryCount }, trigger),
    escalate,
    notifyDocumentLoaded: () => {
      // Timed-out replacements can still recover beneath the prompt.
      if (latest?.superseded) {
        settleLoaded(latest)
      }
    },
    // Restore the budget after sleep without rewriting the diagnostic issue time.
    notifySystemResume: () => {
      if (inFlight) {
        inFlight.capAt = Date.now() + timeoutMs() * RENDERER_RECOVERY_LOAD_CAP_FACTOR
        armTimer(inFlight)
      } else if (latest?.macRecovery === 'waiting' && timer) {
        clearTimer()
        latest.capAt = Date.now() + timeoutMs() * RENDERER_RECOVERY_LOAD_CAP_FACTOR
        waitForMacRecovery(latest)
      }
    },
    clear: () => {
      inFlight = null
      latest = null
      prompt = null
      clearTimer()
      rendererWebContents.off?.('did-navigate', onDidNavigate)
      rendererWebContents.off?.('dom-ready', onDomReady)
      rendererWebContents.off?.('did-fail-load', onDidFailLoad)
    }
  }
}
