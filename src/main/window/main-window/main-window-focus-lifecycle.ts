import type { BrowserWindow } from 'electron'
import { isCrashReportReason } from '../../../shared/crash-reporting/crash-reporting'
import * as RecoveryCircuitBreaker from '../../crash-reporting/recovery/renderer-recovery-circuit-breaker'
import { createLowCommitOomRecoveryGate } from '../../crash-reporting/recovery/low-commit-oom-recovery-gate'
import { installLazyEditableContextMenu } from '../editing/lazy-editable-context-menu'
import { installRendererFocusMirror } from '../renderer-focus-mirror'
import type { CreateMainWindowOptions, MainWindowLoadObserver } from './main-window-contracts'
import { browserRouteWebContentsRegistry } from '../../browser/routing/sessions/browser-route-session-runtime'
import {
  attachBrowserClientPageRenderer,
  retireBrowserClientPageRenderer
} from '../../browser/client-pages/renderer/browser-client-page-renderer-runtime'
import { registerRendererDocumentNavigation } from '../security/renderer-document-navigation'
import { createLazyRendererRecoveryReloadWatchdog } from '../renderer-recovery/lazy-renderer-recovery-reload-watchdog'
import { createRendererLaunchFailureBackoff } from '../renderer-recovery/renderer-launch-failure-backoff'
import { trackRendererLivenessAtDeath } from '../renderer-recovery/renderer-liveness-at-death'
import { setUnreadTaskbarBadgeCount } from '../../windows/taskbar-unread-badge'
import { dropUnreadDockBadgeWindow } from '../../dock/unread-dock-badge-coordinator'

export type MainWindowFocusLifecycle = {
  dispose: () => void
  isFloatingPanelFocused: () => boolean
  isFloatingTerminalInputFocused: () => boolean
  isMarkdownEditorFocused: () => boolean
  isRendererProcessGone: () => boolean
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
  registerRendererDocumentNavigation(rendererWebContents, () => {
    const frame = rendererWebContents.mainFrame
    retireBrowserClientPageRenderer(rendererWebContents)
    resetAllFocus()
    return () => {
      if (
        rendererProcessGone ||
        rendererWebContents.isDestroyed() ||
        rendererWebContents.mainFrame !== frame
      ) {
        return
      }
      attachBrowserClientPageRenderer(rendererWebContents)
    }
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
    isWindowClosing,
    mainWindow,
    opts,
    reloadMainWindow,
    rendererWebContentsId
  })
  let recoveryEpoch = 0
  let disposed = false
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
    const epoch = ++recoveryEpoch
    // Preload during the recovery delay so the watchdog is ready before the timer fires.
    const watchdogReady = recoveryReloadWatchdog.load()
    const launchFailed = details.reason === 'launch-failed'
    const launchRetryDelayMs = launchFailed ? launchFailureBackoff.nextDelayMs() : null
    const goneAt = Date.now()
    // Read commit at death; the next sampler tick would see memory the dead renderer released.
    const lowCommit = lowCommitOomGate.assess(details, goneAt)
    rendererRecoveryTimer = setTimeout(() => {
      rendererRecoveryTimer = null
      void watchdogReady
        .then((watchdog) => {
          if (
            disposed ||
            recoveryEpoch !== epoch ||
            isWindowClosing() ||
            opts?.getIsQuitting?.() ||
            opts?.shouldRecoverRenderer?.(details, rendererWebContentsId) === false ||
            mainWindow.isDestroyed()
          ) {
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
              watchdog.escalate(subject, 'launch-failed')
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
          console.error('[window] Failed to load renderer recovery watchdog:', error)
        )
    }, launchRetryDelayMs ?? 250)
  }
  let lastGoneDetails: Electron.RenderProcessGoneDetails | null = null
  // Re-runs recovery a held-back death skipped, through the same timer, breaker and watchdog.
  const unsubscribeRecoveryResume = opts?.subscribeRendererRecoveryResume?.(() => {
    if (!disposed && rendererProcessGone && lastGoneDetails && !mainWindow.isDestroyed()) {
      scheduleRendererRecovery(lastGoneDetails)
    }
  })
  const rendererLiveness = trackRendererLivenessAtDeath(mainWindow)
  rendererWebContents.on('render-process-gone', (_event, details) => {
    const liveness = rendererLiveness.takeAtRendererGone()
    rendererProcessGone = true
    lastGoneDetails = details
    retireBrowserClientPageRenderer(rendererWebContents)
    browserRouteWebContentsRegistry.retireRenderer(rendererWebContentsId)
    resetAllFocus()
    // Why: the dead renderer can no longer correct the count; hand off to another full window or clear to 0.
    dropUnreadDockBadgeWindow(rendererWebContentsId)
    setUnreadTaskbarBadgeCount(mainWindow, 0)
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
    retireBrowserClientPageRenderer(rendererWebContents)
    resetAllFocus()
  })
  rendererWebContents.on('did-finish-load', () => {
    rendererProcessGone = false
    recoveryEpoch += 1
    attachBrowserClientPageRenderer(rendererWebContents)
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
    notifySystemResume: recoveryReloadWatchdog.notifySystemResume
  }
}
