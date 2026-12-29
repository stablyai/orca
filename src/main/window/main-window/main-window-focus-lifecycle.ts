import { app, type BrowserWindow } from 'electron'
import { stat } from 'node:fs'
import { dirname, join } from 'node:path'
import { isCrashReportReason } from '../../../shared/crash-reporting/crash-reporting'
import * as RecoveryCircuitBreaker from '../../crash-reporting/recovery/renderer-recovery-circuit-breaker'
import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { createLowCommitOomRecoveryGate } from '../../crash-reporting/recovery/low-commit-oom-recovery-gate'
import { installLazyEditableContextMenu } from '../editing/lazy-editable-context-menu'
import { installRendererFocusMirror } from '../renderer-focus-mirror'
import type { CreateMainWindowOptions, MainWindowLoadObserver } from './main-window-contracts'
import { installBrowserClientPagesWhenHubLoads } from '../../browser/hub/browser-hub-loader'
import { registerRendererDocumentNavigation } from '../security/renderer-document-navigation'
import { createLazyRendererRecoveryReloadWatchdog } from '../renderer-recovery/lazy-renderer-recovery-reload-watchdog'
import { createRendererLaunchFailureBackoff } from '../renderer-recovery/renderer-launch-failure-backoff'
import { trackRendererLivenessAtDeath } from '../renderer-recovery/renderer-liveness-at-death'
import { getWindowCloseInFlight } from '../renderer-relays/native-unload-coordinator'
import { dropUnreadDockBadgeWindow } from '../../dock/unread-dock-badge-coordinator'

const STATUS_BREAKPOINT = 0x80000003
const RUNTIME_FILE_POLL_MS = 500
const RUNTIME_FILE_WAIT_MS = 10_000

// Windows updates can briefly remove these files. Each new renderer then crashes before load.
function startRuntimeFileProbe(): () => 'ready' | 'wait' | 'cancel' {
  const directory = dirname(process.execPath)
  const files = ['v8_context_snapshot.bin', 'ffmpeg.dll'].map((name) => ({
    path: join(directory, name),
    missing: false,
    pending: false
  }))
  let waitedMs = 0
  const probe = (): void => {
    for (const file of files) {
      if (file.pending) {
        continue
      }
      file.pending = true
      stat(file.path, (error) => {
        file.pending = false
        file.missing = error?.code === 'ENOENT'
      })
    }
  }
  probe()
  return () => {
    const missing = files.some((file) => file.missing)
    // Only cancel the extra wait. Session end stays latched if the app survives shutdown.
    if ((missing || waitedMs > 0) && isSystemSessionEnding()) {
      return 'cancel'
    }
    // Only a confirmed absence can defer recovery. A slow follow-up keeps that verdict until the cap.
    if (waitedMs >= RUNTIME_FILE_WAIT_MS || !missing) {
      return 'ready'
    }
    waitedMs += RUNTIME_FILE_POLL_MS
    if (waitedMs < RUNTIME_FILE_WAIT_MS) {
      probe()
    }
    return 'wait'
  }
}

export type MainWindowFocusLifecycle = {
  dispose: () => void
  isFloatingPanelFocused: () => boolean
  isFloatingTerminalInputFocused: () => boolean
  isMarkdownEditorFocused: () => boolean
  isRendererProcessGone: () => boolean
  notifyQuitAborted: () => void
  isShortcutRecorderFocused: () => boolean
  isTerminalInputFocused: () => boolean
  /** Relays powerMonitor 'resume' so a suspend-frozen recovery-reload timer does not fire against an unbudgeted load. */
  notifySystemResume: () => void
}

export function installMainWindowFocusLifecycle(args: {
  isWindowClosing: () => boolean
  mainWindow: BrowserWindow
  opts?: CreateMainWindowOptions
  reloadMainWindow: (observer: MainWindowLoadObserver) => void
  rendererWebContentsId: number
}): MainWindowFocusLifecycle {
  const { isWindowClosing, mainWindow, opts, reloadMainWindow, rendererWebContentsId } = args
  // Capture once: the BrowserWindow getter throws after close, but late IPC and webContents events can still arrive.
  const rendererWebContents = mainWindow.webContents
  // Mirror focus carve-outs before main shortcut resolution (TipTap Cmd/Ctrl+B, terminal-first, floating, shortcut recorder).
  const focusMirror = installRendererFocusMirror(rendererWebContents)
  // A titlebar drag never reaches the page, so tell it to release terminal focus (Cmd+= back to UI zoom).
  const onWillMove = (): void => {
    if (focusMirror.isTerminalInputFocused() && !rendererWebContents.isDestroyed()) {
      rendererWebContents.send('window:will-move')
    }
  }
  mainWindow.on('will-move', onWillMove)

  const editableContextMenu = installLazyEditableContextMenu(mainWindow, rendererWebContents)

  // Dead renderers cannot clear focus mirrors; reset carve-outs so later lifecycles retain app shortcuts.
  const resetAllFocus = (): void => {
    editableContextMenu.reset()
    focusMirror.reset()
  }
  let rendererProcessGone = false
  let lastGoneDetails: Electron.RenderProcessGoneDetails | null = null
  installBrowserClientPagesWhenHubLoads(rendererWebContents, { primary: true })
  registerRendererDocumentNavigation(rendererWebContents, () => {
    resetAllFocus()
  })
  let rendererRecoveryTimer: ReturnType<typeof setTimeout> | null = null
  // Bound deterministic renderer crash loops with a rolling recovery breaker.
  const rendererRecoveryCircuitBreaker = new RecoveryCircuitBreaker.RendererRecoveryCircuitBreaker({
    windowMs: RecoveryCircuitBreaker.DEFAULT_RENDERER_RECOVERY_WINDOW_MS,
    maxRecoveries: RecoveryCircuitBreaker.DEFAULT_RENDERER_RECOVERY_MAX_RECOVERIES
  })
  const launchFailureBackoff = createRendererLaunchFailureBackoff()
  const lowCommitOomGate = createLowCommitOomRecoveryGate()
  const clearRendererRecoveryTimer = (): void => {
    if (rendererRecoveryTimer) {
      clearTimeout(rendererRecoveryTimer)
      rendererRecoveryTimer = null
    }
  }
  // A live blank load emits no failure and no renderer death; only the watchdog detects this stall.
  const recoveryReloadWatchdog = createLazyRendererRecoveryReloadWatchdog({
    isRecoveryPending: () => rendererRecoveryTimer !== null,
    canRetryLaunch: () =>
      lastGoneDetails !== null &&
      opts?.shouldRecoverRenderer?.(lastGoneDetails, rendererWebContentsId) !== false,
    isWindowClosing,
    mainWindow,
    opts,
    reloadMainWindow,
    rendererWebContentsId
  })
  let recoveryEpoch = 0
  let lastLoadedEpoch = 0
  let disposed = false
  let retryAfterQuitAbort: (() => void) | null = null
  const scheduleRendererRecovery = (details: Electron.RenderProcessGoneDetails): void => {
    if (
      rendererRecoveryTimer ||
      !details ||
      !isCrashReportReason(details.reason) ||
      isWindowClosing() ||
      opts?.getIsQuitting?.() ||
      opts?.shouldRecoverRenderer?.(details, rendererWebContentsId) === false ||
      mainWindow.isDestroyed()
    ) {
      return
    }
    if (details.reason === 'launch-failed') {
      const current = (): boolean => !disposed && rendererProcessGone && lastGoneDetails === details
      const retry = (): void => {
        if (current()) {
          scheduleRendererRecovery(details)
        }
      }
      const resume = (): void => {
        // Another window can still cancel a Quit chosen in the low-memory dialog.
        if (opts?.getIsQuitting?.()) {
          retryAfterQuitAbort = retry
        } else {
          retry()
        }
      }
      if (recoveryReloadWatchdog.deferLaunchForLowCommitPrompt({ current, resume })) {
        return
      }
    }
    const epoch = ++recoveryEpoch
    // Preload during the recovery delay so the watchdog is ready before the timer fires.
    const watchdogReady = recoveryReloadWatchdog.load()
    const launchFailed = details.reason === 'launch-failed'
    const launchRetryDelayMs = launchFailed ? launchFailureBackoff.nextDelayMs() : null
    const goneAt = Date.now()
    // Read commit at death; the next sampler tick would see memory the dead renderer released.
    const lowCommit = lowCommitOomGate.assess(details, goneAt)
    const checkRuntimeFiles =
      process.platform === 'win32' &&
      app.isPackaged &&
      details.reason === 'crashed' &&
      details.exitCode >>> 0 === STATUS_BREAKPOINT &&
      !isSystemSessionEnding() &&
      rendererRecoveryCircuitBreaker.recentRecoveryCount(goneAt) === 0
        ? startRuntimeFileProbe()
        : undefined
    const recover = (): void => {
      rendererRecoveryTimer = null
      void watchdogReady
        .then((watchdog) => {
          if (
            !watchdog ||
            disposed ||
            recoveryEpoch !== epoch ||
            isWindowClosing() ||
            opts?.getIsQuitting?.() ||
            opts?.shouldRecoverRenderer?.(details, rendererWebContentsId) === false ||
            mainWindow.isDestroyed()
          ) {
            return
          }
          const runtimeFiles = checkRuntimeFiles?.()
          if (runtimeFiles === 'cancel') {
            return
          }
          if (runtimeFiles === 'wait') {
            rendererRecoveryTimer = setTimeout(recover, RUNTIME_FILE_POLL_MS)
            return
          }
          lowCommitOomGate.recordRecoveredDeath(details, goneAt)
          if (lowCommit) {
            // Reload would OOM again on the starved host; the user must free commit.
            watchdog.escalate(
              {
                details,
                recentRecoveryCount: rendererRecoveryCircuitBreaker.recentRecoveryCount(Date.now())
              },
              'low-commit',
              lowCommit
            )
            return
          }
          // Spawn refusal needs its own bounded backoff, independent of crash-loop accounting.
          if (launchFailed) {
            const subject = { details, recentRecoveryCount: launchFailureBackoff.attempts() }
            if (launchRetryDelayMs === null) {
              watchdog.escalate(
                {
                  ...subject,
                  launchState: () => {
                    // A workspace selection can reload this same window underneath the dialog.
                    if (!rendererProcessGone && rendererLiveness.hasLoadedDocument()) {
                      return 'recovered'
                    }
                    // Duplicate launch failures can also arrive after the prompt opens.
                    return lastLoadedEpoch < epoch &&
                      lastGoneDetails?.reason === details.reason &&
                      lastGoneDetails.exitCode === details.exitCode
                      ? 'exhausted'
                      : 'superseded'
                  }
                },
                'launch-failed'
              )
            } else {
              watchdog.issue(details, subject.recentRecoveryCount)
            }
            return
          }
          const recovery = rendererRecoveryCircuitBreaker.registerRecoveryAttempt(Date.now())
          if (!recovery.allowed) {
            // Stop repeated crashes through the one-prompt watchdog; it also watches manual retry so another stall cannot strand a blank window.
            watchdog.escalate(
              { details, recentRecoveryCount: recovery.recentRecoveryCount },
              'crash-loop'
            )
            return
          }
          // Transient renderer/Network Service loss can blank Chromium; reload the document to recover.
          watchdog.issue(details, recovery.recentRecoveryCount)
        })
        .catch((error: unknown) =>
          console.error('[window] Failed to run renderer recovery:', error)
        )
    }
    rendererRecoveryTimer = setTimeout(recover, launchRetryDelayMs ?? 250)
  }
  // Re-runs recovery a held-back death skipped, through the same timer, breaker and watchdog.
  const unsubscribeRecoveryResume = opts?.subscribeRendererRecoveryResume?.(() => {
    if (!disposed && rendererProcessGone && lastGoneDetails && !mainWindow.isDestroyed()) {
      scheduleRendererRecovery(lastGoneDetails)
    }
  })
  const rendererLiveness = trackRendererLivenessAtDeath(
    mainWindow,
    Date.now,
    () =>
      !disposed &&
      !isWindowClosing() &&
      !getWindowCloseInFlight(rendererWebContents) &&
      !opts?.getIsQuitting?.()
  )
  rendererWebContents.on('render-process-gone', (_event, details) => {
    const liveness = rendererLiveness.takeAtRendererGone()
    rendererProcessGone = true
    lastGoneDetails = details
    resetAllFocus()
    // Why: the dead renderer can no longer correct the count; hand off to another full window or clear to 0.
    dropUnreadDockBadgeWindow(rendererWebContentsId)
    // macOS reports close teardown as renderer killed/SIGKILL; do not treat window-close noise as a crash.
    if (!isWindowClosing()) {
      // Let the recorder classify crashes so expected-teardown evidence remains reachable.
      opts?.onRendererProcessGone?.(details, rendererWebContentsId, liveness)
    }
    if (!isWindowClosing()) {
      console.error('[window] Renderer process gone; close confirmation will be bypassed', details)
    }
    scheduleRendererRecovery(details)
  })
  rendererWebContents.on('destroyed', () => {
    resetAllFocus()
  })
  rendererWebContents.on('did-finish-load', () => {
    rendererProcessGone = false
    recoveryEpoch += 1
    lastLoadedEpoch = recoveryEpoch
    clearRendererRecoveryTimer()
    launchFailureBackoff.reset()
    recoveryReloadWatchdog.notifyDocumentLoaded()
  })

  const dispose = (): void => {
    disposed = true
    unsubscribeRecoveryResume?.()
    recoveryEpoch += 1
    resetAllFocus()
    clearRendererRecoveryTimer()
    recoveryReloadWatchdog.clear()
    editableContextMenu.dispose()
    mainWindow.removeListener('will-move', onWillMove)
    focusMirror.dispose()
  }
  return {
    dispose,
    isFloatingPanelFocused: focusMirror.isFloatingPanelFocused,
    isFloatingTerminalInputFocused: focusMirror.isFloatingTerminalInputFocused,
    isMarkdownEditorFocused: focusMirror.isMarkdownEditorFocused,
    isRendererProcessGone: () => rendererProcessGone,
    isShortcutRecorderFocused: focusMirror.isShortcutRecorderFocused,
    isTerminalInputFocused: focusMirror.isTerminalInputFocused,
    notifyQuitAborted: () => {
      const retry = retryAfterQuitAbort
      retryAfterQuitAbort = null
      retry?.()
    },
    notifySystemResume: recoveryReloadWatchdog.notifySystemResume
  }
}
