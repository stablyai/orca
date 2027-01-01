import { app } from 'electron'

import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { mainWindowLoadErrorCode } from './main-window-load-error-code'
import type {
  DeferredLaunch,
  RecoveryExhaustionCause,
  RecoveryPromptSubject,
  RecoveryReload,
  RecoveryReloadSeed,
  RecoveryReloadTrigger,
  ReloadWatchdogOptions,
  RendererRecoveryReloadWatchdog
} from './renderer-recovery-reload-contracts'
import * as policy from './renderer-recovery-reload-policy'

export type * from './renderer-recovery-reload-contracts'

// Field recoveries took up to 30.4s; allow 45s before retrying a load with no document.
export const RENDERER_RECOVERY_LOAD_TIMEOUT_MS = 45_000
// Vite cold starts need a longer budget than packaged files.
export const RENDERER_RECOVERY_DEV_LOAD_TIMEOUT_MS = 180_000
// Milestones may extend the budget, but cannot postpone the prompt indefinitely.
const RENDERER_RECOVERY_LOAD_CAP_FACTOR = 2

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
  let prompt: {
    subject: RecoveryPromptSubject
    cause: RecoveryExhaustionCause
    launch?: DeferredLaunch
  } | null = null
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

  const armExitCheck = (check: () => void, ms: number): void => {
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
    // A restart or queued recovery may release the window after the load deadline.
    if (reload.exitRecovery && hasRecoveryOwner() && !isRecoveryTargetGone()) {
      armExitCheck(() => onBudgetExpired(reload), policy.RECOVERY_RECHECK_MS)
      return
    }
    fail(reload)
  }

  const start = (seed: RecoveryReloadSeed, trigger: RecoveryReloadTrigger): void => {
    const issuedAt = Date.now()
    const reload: RecoveryReload = {
      ...seed,
      trigger,
      issuedAt,
      capAt: issuedAt + timeoutMs() * RENDERER_RECOVERY_LOAD_CAP_FACTOR,
      milestone: 'none',
      progressedSinceArm: false,
      superseded: false
    }
    policy.inheritCommittedWait(reload, latest, trigger)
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
    const deferredLaunch = prompt?.launch?.current() === true
    prompt = null
    // A late recovery makes the prompt's Reload unnecessary.
    if (documentLanded) {
      return
    }
    start({ attempt: 1, details, recentRecoveryCount, deferredLaunch }, 'manual-retry')
  }

  const escalate: RendererRecoveryReloadWatchdog['escalate'] = (subject, cause, lowCommit) => {
    // A new crash invalidates any document that landed while the prompt was open.
    documentLanded = false
    if (prompt) {
      return
    }
    prompt = { subject, cause }
    opts?.onRendererRecoveryExhausted?.({
      details: subject.details,
      webContentsId: rendererWebContentsId,
      recentRecoveryCount: subject.recentRecoveryCount,
      ...(subject.launchState ? { launchState: subject.launchState } : {}),
      cause,
      ...(lowCommit ? { lowCommit } : {}),
      // Watch manual retries too, so another stall can offer recovery again.
      retry: () => retryFrom(subject),
      dismiss: () => {
        if (prompt?.subject === subject) {
          // A failed dialog can leave a launch waiting. Manual Reload already cleared the prompt.
          const { launch } = prompt
          prompt = null
          launch?.resume()
        }
      }
    })
  }

  const isClosing = (): boolean => isWindowClosing() || opts?.getIsQuitting?.() === true
  const hasRecoveryOwner = (): boolean =>
    isClosing() || isRecoveryPending() || opts?.isRendererRecoveryHeld?.() === true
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
    policy.adoptNavigation(latest)
    inFlight = latest
    armTimer(latest)
  }

  // Only a blank manual retry inherits launch grace. A committed failure still waits for an OOM.
  const needsLaunchGrace = (reload: RecoveryReload): boolean =>
    policy.isWindowsLaunch(reload) ||
    (reload.deferredLaunch === true && reload.milestone === 'none')

  const retryBlocked = (reload: RecoveryReload): boolean =>
    prompt !== null || isRecoveryPending() || (needsLaunchGrace(reload) && !canRetryLaunch())

  const retryBlank = ({ attempt, details, recentRecoveryCount }: RecoveryReload): void =>
    start({ attempt: attempt + 1, details, recentRecoveryCount }, 'automatic')

  const waitForExitRecovery = (reload: RecoveryReload): void => {
    if (!reload.exitRecovery || reload.exitRecovery === 'followup') {
      reload.exitRecovery = 'waiting'
    }
    rendererWebContents.on('did-start-navigation', onRetryNavigation)
    const check = (): void => {
      if (latest !== reload || isRecoveryTargetGone() || prompt) {
        clearTimer()
        return
      }
      if (hasRecoveryOwner()) {
        armExitCheck(check, policy.RECOVERY_RECHECK_MS)
        return
      }
      if (reload.exitRecovery === 'retry') {
        if (canRetryLaunch()) {
          clearTimer()
          retryBlank(reload)
          return
        }
        // A manual reload can veto the retry, then expire without starting navigation.
        const remaining = policy.remainingRetryVetoTime(reload, timeoutMs())
        if (remaining > 0) {
          armExitCheck(check, Math.min(remaining, policy.RECOVERY_RECHECK_MS))
          return
        }
      }
      clearTimer()
      escalate(reload, 'reload-stalled')
    }
    const withinBudget = (ms: number): number =>
      Math.min(ms, Math.max(0, reload.capAt - Date.now()))
    const allowExitDispatch = (): void =>
      armExitCheck(check, withinBudget(policy.RENDERER_EXIT_GRACE_MS))
    if (process.platform === 'darwin') {
      allowExitDispatch()
    } else {
      // After a main thread stall an expired timer can run ahead of the queued renderer exit.
      armExitCheck(allowExitDispatch, withinBudget(policy.RENDERER_EXIT_WAIT_MS))
    }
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
    // An error page can cancel queued recovery even after a replacement times out.
    if (
      reload.exitRecovery &&
      !prompt &&
      (reload.exitRecovery !== 'followup' || hasRecoveryOwner())
    ) {
      waitForExitRecovery(reload)
      return
    }
    if (retryBlocked(reload)) {
      return
    }
    if (policy.shouldWaitForRendererExit(reload, errorCode, rendererWebContents)) {
      if (policy.canRetryBlank(reload)) {
        // A blank followup still gets its retry if no exit arrives.
        reload.exitRecovery = 'retry'
        // A native replacement inherits the blank retry's PTY protection and deadline.
        opts?.onBeforeRecoveryReload?.(rendererWebContentsId, 'pending-retry')
        reload.capAt = Date.now() + timeoutMs() * RENDERER_RECOVERY_LOAD_CAP_FACTOR
      }
      waitForExitRecovery(reload)
      return
    }
    // Restart only loads with no document; preserve progress until the user chooses Reload.
    if (policy.canRetryBlank(reload)) {
      if (needsLaunchGrace(reload) && errorCode === 'ERR_FAILED') {
        rendererWebContents.on('did-start-navigation', onRetryNavigation)
        timer = setTimeout(() => {
          clearTimer()
          if (latest === reload && !isStopping() && !retryBlocked(reload)) {
            retryBlank(reload)
          }
        }, policy.WINDOWS_LAUNCH_FAILURE_GRACE_MS)
        timer.unref?.()
      } else {
        retryBlank(reload)
      }
      return
    }
    escalate(reload, 'reload-stalled')
  }

  // Commit and DOM-ready distinguish a blank load from a document still loading.
  const onDidNavigate = (): void => policy.observeMilestone(inFlight, 'committed')
  const onDomReady = (): void => policy.observeMilestone(inFlight, 'dom-ready')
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
    deferLaunchForLowCommitPrompt: (launch) => {
      if (prompt?.cause !== 'low-commit' || !opts?.onRendererRecoveryExhausted) {
        return false
      }
      prompt.launch = launch
      // The renderer died again, so a late success no longer makes Reload redundant.
      documentLanded = false
      return true
    },
    issue: (details, recentRecoveryCount, trigger = 'automatic') =>
      start({ attempt: 1, details, recentRecoveryCount }, trigger),
    escalate,
    notifyDocumentLoaded: () => {
      // The PTY finish listener runs next. A native load can outlast the 10 s mark.
      if (latest?.protectReplacementPtys) {
        latest.protectReplacementPtys = false
        opts?.onBeforeRecoveryReload?.(rendererWebContentsId, 'pending-retry')
      }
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
      } else if (latest?.exitRecovery && latest.exitRecovery !== 'followup' && timer) {
        clearTimer()
        latest.capAt = Date.now() + timeoutMs() * RENDERER_RECOVERY_LOAD_CAP_FACTOR
        waitForExitRecovery(latest)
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
