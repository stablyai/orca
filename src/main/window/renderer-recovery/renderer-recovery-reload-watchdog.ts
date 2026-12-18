import { app, type BrowserWindow } from 'electron'

import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import type { LowCommitOomVerdict } from '../../crash-reporting/recovery/low-commit-oom-recovery-gate'
import type {
  CreateMainWindowOptions,
  MainWindowLoadObserver,
  RecoveryExhaustionCause,
  RecoveryPromptSubject,
  RecoveryReloadMilestone,
  RecoveryReloadTrigger,
  RendererRecoveryReloadWatchdog
} from '../main-window/main-window-contracts'
import { mainWindowLoadErrorCode } from './main-window-load-error-code'

export type { RendererRecoveryReloadWatchdog } from '../main-window/main-window-contracts'
// Field recoveries took up to 30.4s; allow 45s before retrying a load with no document.
export const RENDERER_RECOVERY_LOAD_TIMEOUT_MS = 45_000
// Vite cold starts need a longer budget than packaged files.
export const RENDERER_RECOVERY_DEV_LOAD_TIMEOUT_MS = 180_000
const RENDERER_RECOVERY_LOAD_ATTEMPTS = 2
const RENDERER_RECOVERY_LOAD_CAP_FACTOR = 2
const MILESTONE_RANK: Record<RecoveryReloadMilestone, number> = {
  none: 0,
  committed: 1,
  'dom-ready': 2
}

type RecoveryReloadSeed = RecoveryPromptSubject & { attempt: number }
type RecoveryReload = RecoveryReloadSeed & {
  issuedAt: number
  capAt: number
  milestone: RecoveryReloadMilestone
  progressedSinceArm: boolean
  superseded: boolean
}

/** Bounds stalled recovery reloads while still observing success after escalation. */
export function createRendererRecoveryReloadWatchdog({
  isRecoveryPending,
  isWindowClosing,
  mainWindow,
  opts,
  reloadMainWindow,
  rendererWebContentsId
}: {
  /** True when a renderer death has already queued its own recovery, which then owns the next load. */
  isRecoveryPending: () => boolean
  isWindowClosing: () => boolean
  mainWindow: BrowserWindow
  opts?: CreateMainWindowOptions
  reloadMainWindow: (observer: MainWindowLoadObserver) => void
  rendererWebContentsId: number
}): RendererRecoveryReloadWatchdog {
  // Cache before teardown: accessing a destroyed window's webContents throws.
  const rendererWebContents = mainWindow.webContents
  let inFlight: RecoveryReload | null = null
  // Retain timed-out loads so a late success can disarm the prompt's Reload.
  let latest: RecoveryReload | null = null
  // Keep one prompt until answered; native message boxes cannot be dismissed programmatically.
  let prompt: RecoveryPromptSubject | null = null
  let documentLanded = false
  let cleared = false
  let retryChecking = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const isShutdownOrDestroyed = (): boolean =>
    cleared ||
    isWindowClosing() ||
    opts?.getIsQuitting?.() === true ||
    mainWindow.isDestroyed() ||
    isSystemSessionEnding()

  const clearTimer = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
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

  const onBudgetExpired = (reload: RecoveryReload): void => {
    if (inFlight !== reload) {
      return
    }
    if (reload.progressedSinceArm && Date.now() < reload.capAt) {
      armTimer(reload)
    } else {
      fail(reload)
    }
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

  const canContinueAfterCheck = (
    details: Electron.RenderProcessGoneDetails,
    expectedLatest: RecoveryReload | null
  ): boolean =>
    !isShutdownOrDestroyed() &&
    !documentLanded &&
    latest === expectedLatest &&
    inFlight === null &&
    !isRecoveryPending() &&
    opts?.shouldRecoverRenderer?.(details, rendererWebContentsId) !== false

  const runWhenRecoveryAllowed = (
    onDone: (allowed: boolean) => void,
    holdRetryCheck = false
  ): void => {
    const check = opts?.canRecoverRenderer
    if (!check) {
      onDone(true)
      return
    }
    if (holdRetryCheck) {
      retryChecking = true
    }
    const settle = (allowed: boolean): void => {
      if (holdRetryCheck) {
        retryChecking = false
      }
      if (!cleared) {
        onDone(allowed)
      }
    }
    void check().then(settle, () => settle(true))
  }

  const retryFrom = (subject: RecoveryPromptSubject): void => {
    if (retryChecking || isShutdownOrDestroyed()) {
      return
    }
    if (documentLanded) {
      prompt = null
      return
    }
    const expectedLatest = latest
    // Hold prompt and retryChecking across the await so concurrent failures cannot stack a prompt.
    runWhenRecoveryAllowed((allowed) => {
      prompt = null
      if (allowed && canContinueAfterCheck(subject.details, expectedLatest)) {
        start(
          {
            attempt: 1,
            details: subject.details,
            recentRecoveryCount: subject.recentRecoveryCount
          },
          'manual-retry'
        )
      }
    }, true)
  }

  const escalate = (
    subject: RecoveryPromptSubject,
    cause: RecoveryExhaustionCause,
    lowCommit?: LowCommitOomVerdict
  ): void => {
    documentLanded = false
    if (prompt || retryChecking) {
      return
    }
    prompt = subject
    opts?.onRendererRecoveryExhausted?.({
      details: subject.details,
      webContentsId: rendererWebContentsId,
      recentRecoveryCount: subject.recentRecoveryCount,
      cause,
      ...(lowCommit ? { lowCommit } : {}),
      retry: () => retryFrom(subject)
    })
  }

  const fail = (reload: RecoveryReload, errorCode?: string): void => {
    if (inFlight !== reload || isShutdownOrDestroyed()) {
      return
    }
    inFlight = null
    clearTimer()
    opts?.onRecoveryReloadOutcome?.({
      status: errorCode === undefined ? 'timeout' : 'failed',
      attempt: reload.attempt,
      elapsedMs: Math.max(0, Date.now() - reload.issuedAt),
      progress: reload.milestone,
      ...(errorCode === undefined ? {} : { errorCode })
    })
    if (prompt || retryChecking || isRecoveryPending()) {
      return
    }
    runWhenRecoveryAllowed((allowed) => {
      if (
        !allowed ||
        prompt !== null ||
        retryChecking ||
        !canContinueAfterCheck(reload.details, reload)
      ) {
        return
      }
      if (reload.attempt < RENDERER_RECOVERY_LOAD_ATTEMPTS && reload.milestone === 'none') {
        start({ ...reload, attempt: reload.attempt + 1 }, 'automatic')
        return
      }
      escalate(reload, 'reload-stalled')
    })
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
      if (!inFlight) {
        return
      }
      inFlight.capAt = Date.now() + timeoutMs() * RENDERER_RECOVERY_LOAD_CAP_FACTOR
      armTimer(inFlight)
    },
    clear: () => {
      cleared = true
      retryChecking = false
      inFlight = latest = prompt = null
      clearTimer()
      rendererWebContents.off?.('did-navigate', onDidNavigate)
      rendererWebContents.off?.('dom-ready', onDomReady)
      rendererWebContents.off?.('did-fail-load', onDidFailLoad)
    }
  }
}
