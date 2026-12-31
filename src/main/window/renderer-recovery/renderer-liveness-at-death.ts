import type { BrowserWindow } from 'electron'
import { rendererCrashBreadcrumbOrigin } from '#shared/crash-reporting/crash-breadcrumb-origin'
import { recordCoalescedDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { RendererRecoveryCircuitBreaker } from '../../crash-reporting/recovery/renderer-recovery-circuit-breaker'
import {
  capturePtyTreeMemoryAtIncident,
  renamePtyTreeMemoryDetails
} from '../../crash-reporting/memory/pre-gone-pty-tree-memory'
import { askAboutStuckWindow, clearStuckWindow, markWindowStuck } from './stuck-window-prompt'
import { UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS } from './unresponsive-transition-trace'

/** Windows killed/exit1 cannot identify Task Manager, EDR or Orca as the cause. Retain prior hang/load state to distinguish users terminating a frozen app from unexplained external kills. */
export type RendererLivenessAtDeath = {
  /** Set only while Chromium flags the renderer hung (needs ~15s of unacknowledged input); absent = not detected hung. */
  rendererUnresponsiveForMs?: number
  /** False when the current document never finished loading, or its load failed (blank window). */
  rendererDocumentLoaded: boolean
  /** Present when the current main-frame load failed; Electron still fires did-finish-load after it. */
  rendererDocumentLoadFailed?: true
  /** Age of the current document, so "never loaded" reads as seconds or minutes. */
  rendererDocumentAgeMs: number
  /** Absent when the window was already destroyed. */
  mainWindowState?: 'visible' | 'minimized' | 'hidden'
  mainWindowFocused?: boolean
}

// Window/WebContents listeners die with their owners; no separate disposal.
type RendererLivenessTracker = {
  hasLoadedDocument: () => boolean
  /** Snapshot death and clear hung state so replacement responsiveness is not attributed to the dead renderer. */
  takeAtRendererGone: () => RendererLivenessAtDeath
}

const PROLONGED_UNRESPONSIVE_MS = 30_000

export function trackRendererLivenessAtDeath(
  window: BrowserWindow,
  now: () => number = Date.now,
  canRecoverInput: () => boolean = () => false
): RendererLivenessTracker {
  const contents = window.webContents
  let unresponsiveSince: number | null = null
  let documentLoaded = false
  let documentLoadFailed = false
  let documentStartedAt = now()
  let captureEpoch = 0
  let capture: { stop: () => void } | null = null
  let prolongedUnresponsiveTimer: ReturnType<typeof setTimeout> | null = null
  const inputRecoveryBreaker = new RendererRecoveryCircuitBreaker({
    windowMs: 10 * 60_000,
    maxRecoveries: 1
  })
  let recoveringInput = false
  const clearProlongedUnresponsiveTimer = (): void => {
    if (prolongedUnresponsiveTimer) {
      clearTimeout(prolongedUnresponsiveTimer)
      prolongedUnresponsiveTimer = null
    }
  }
  const stopCapture = (): void => {
    captureEpoch++
    capture?.stop()
    capture = null
    clearStuckWindow(window)
  }

  // Chromium repeats `unresponsive` at most every 15s, on new input, so a declined attempt retries there.
  const recoverStalledInput = (): void => {
    if (
      recoveringInput ||
      !documentLoaded ||
      !canRecoverInput() ||
      inputRecoveryBreaker.recentRecoveryCount(now()) > 0
    ) {
      if (!recoveringInput) {
        void askAboutStuckWindow(window)
      }
      return
    }
    recoveringInput = true
    const epoch = captureEpoch
    const isCurrent = (): boolean =>
      epoch === captureEpoch &&
      unresponsiveSince !== null &&
      documentLoaded &&
      canRecoverInput() &&
      !window.isDestroyed()
    void import('./renderer-input-stall-recovery')
      .then(({ recoverRendererInputStall }) => {
        if (!isCurrent()) {
          return
        }
        return recoverRendererInputStall(window, isCurrent, () => {
          const attempt = inputRecoveryBreaker.registerRecoveryAttempt(now())
          if (attempt.allowed) {
            recordCoalescedDurableCrashBreadcrumb({
              name: 'renderer_input_stall_recovery_reload',
              origin: rendererCrashBreadcrumbOrigin(contents.id),
              coalesceKey: `renderer-input-stall-recovery:${contents.id}`,
              minIntervalMs: UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS,
              flushMode: 'async'
            })
          }
          return attempt.allowed
        })
      })
      .catch((error: unknown) => console.warn('[window] Input recovery failed:', error))
      .finally(() => {
        recoveringInput = false
        if (epoch !== captureEpoch && unresponsiveSince !== null) {
          return recoverStalledInput()
        }
        // Recovery goes first because it loses nothing; a reload it starts clears the stuck state.
        void askAboutStuckWindow(window)
      })
  }

  const onUnresponsive = (): void => {
    if (unresponsiveSince === null) {
      const epoch = ++captureEpoch
      unresponsiveSince = now()
      void import('../../hang-watchdog/renderer-hang-capture')
        .then((collector) => {
          if (epoch === captureEpoch && unresponsiveSince !== null && !window.isDestroyed()) {
            capture = collector.startRendererHangCapture(window)
          }
        })
        .catch(() => {})
      if (!contents.isDestroyed?.() && !contents.isDevToolsOpened?.()) {
        prolongedUnresponsiveTimer = setTimeout(() => {
          prolongedUnresponsiveTimer = null
          if (
            epoch !== captureEpoch ||
            unresponsiveSince === null ||
            window.isDestroyed() ||
            contents.isDestroyed?.() ||
            contents.isDevToolsOpened?.()
          ) {
            return
          }
          void capturePtyTreeMemoryAtIncident({ allowCachedFallback: true })
            .then((details) => {
              if (
                !details ||
                epoch !== captureEpoch ||
                unresponsiveSince === null ||
                window.isDestroyed()
              ) {
                return
              }
              recordCoalescedDurableCrashBreadcrumb({
                name: 'renderer_unresponsive_terminal_memory',
                data: renamePtyTreeMemoryDetails(details, 'ptyTreeMemoryAtUnresponsive'),
                coalesceKey: `main-window-renderer-unresponsive-terminal-memory:${contents.id}`,
                minIntervalMs: UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS,
                origin: rendererCrashBreadcrumbOrigin(contents.id),
                flushMode: 'async'
              })
            })
            .catch(() => {})
        }, PROLONGED_UNRESPONSIVE_MS)
        prolongedUnresponsiveTimer.unref?.()
      }
    }
    markWindowStuck(window)
    recoverStalledInput()
    recordCoalescedDurableCrashBreadcrumb({
      name: 'renderer_unresponsive',
      coalesceKey: 'main-window-renderer-unresponsive',
      minIntervalMs: UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS
    })
  }
  const onResponsive = (): void => {
    if (unresponsiveSince === null) {
      return
    }
    const hungForMs = now() - unresponsiveSince
    clearProlongedUnresponsiveTimer()
    stopCapture()
    unresponsiveSince = null
    recordCoalescedDurableCrashBreadcrumb({
      name: 'renderer_responsive',
      data: { hungForMs },
      coalesceKey: 'main-window-renderer-responsive',
      minIntervalMs: UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS
    })
  }
  // Reset at navigation start: failed loads never commit and would otherwise inherit the previous document's healthy state.
  const onNavigationStart = (details?: {
    isMainFrame?: boolean
    isSameDocument?: boolean
  }): void => {
    // Malformed details must not throw and suppress later emitter listeners.
    if (!details?.isMainFrame || details.isSameDocument) {
      return
    }
    unresponsiveSince = null
    clearProlongedUnresponsiveTimer()
    documentLoaded = false
    stopCapture()
    documentLoadFailed = false
    documentStartedAt = now()
  }
  const onLoadFailed = (
    _event: unknown,
    errorCode: number,
    _description: string,
    _url: string,
    isMainFrame: boolean
  ): void => {
    // -3 (ERR_ABORTED) is a superseded navigation, not a failed document.
    if (isMainFrame && errorCode !== -3) {
      documentLoadFailed = true
    }
  }
  const onLoaded = (): void => {
    documentLoaded = !documentLoadFailed
  }
  window.on('unresponsive', onUnresponsive)
  window.on('responsive', onResponsive)
  contents.on('did-start-navigation', onNavigationStart)
  contents.on('did-fail-load', onLoadFailed)
  contents.on('did-finish-load', onLoaded)
  contents.on('destroyed', () => {
    stopCapture()
    clearProlongedUnresponsiveTimer()
  })

  return {
    hasLoadedDocument: () => documentLoaded,
    takeAtRendererGone: () => {
      stopCapture()
      clearProlongedUnresponsiveTimer()
      const at = now()
      const state: RendererLivenessAtDeath = {
        ...(unresponsiveSince === null
          ? {}
          : { rendererUnresponsiveForMs: at - unresponsiveSince }),
        rendererDocumentLoaded: documentLoaded,
        ...(documentLoadFailed ? { rendererDocumentLoadFailed: true } : {}),
        rendererDocumentAgeMs: at - documentStartedAt,
        ...readWindowState(window)
      }
      unresponsiveSince = null
      return state
    }
  }
}

function readWindowState(
  window: BrowserWindow
): Pick<RendererLivenessAtDeath, 'mainWindowState' | 'mainWindowFocused'> {
  // This runs before recovery scheduling; destroyed-window getters must not throw and prevent recovery.
  try {
    if (window.isDestroyed()) {
      return {}
    }
    return {
      mainWindowState: window.isMinimized()
        ? 'minimized'
        : window.isVisible()
          ? 'visible'
          : 'hidden',
      mainWindowFocused: window.isFocused()
    }
  } catch {
    return {}
  }
}
