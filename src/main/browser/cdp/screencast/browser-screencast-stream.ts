import type { WebContents } from 'electron'
import { BrowserError } from '../../browser-error'
import {
  acquireElectronDebugger,
  type ElectronDebuggerLease
} from '../debugger/electron-debugger-lease'
import {
  browserScreencastDialogEvent,
  createBrowserScreencastPageEventHandler
} from './browser-screencast-cdp-events'
import { emitCleanFrameAcrossLanes } from './browser-screencast-clean-frame'
import { runDebuggerCommandWithTimeout } from './browser-screencast-debugger-command'
import { createBrowserScreencastDeviceMetrics } from './browser-screencast-device-metrics'
import {
  createBrowserScreencastLane,
  type BrowserScreencastLaneController
} from './browser-screencast-lane'
import {
  attachOrcaPageSession,
  detachOrcaPageSession,
  releaseOrcaPageSession
} from '../input/guest-frame-input-sessions'
import { sendGuestCdpCommand } from '../debugger/guest-cdp-command'
import {
  answerBrowserJavaScriptDialog,
  declineUnseenBrowserPrompt,
  getBrowserJavaScriptDialog,
  watchBrowserJavaScriptDialogs
} from '../../guest-lifecycle/prompts/browser-javascript-dialogs'
import { waitForBrowserGuestLoad } from '../../guest-lifecycle/browser-guest-load'
import { guestLoads } from '../../guest-lifecycle/browser-page-attach'
import { createBrowserScreencastEmulatedViewport } from './browser-screencast-emulated-viewport'
import { createBrowserScreencastReemulateScheduler } from './browser-screencast-reemulate-scheduler'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastLane,
  BrowserScreencastLaneViewers,
  BrowserScreencastOptions,
  BrowserScreencastSession,
  BrowserScreencastViewport
} from './browser-screencast-stream-types'

const NO_FRAME_TIMEOUT_MS = 10_000

export async function startBrowserScreencast(
  webContents: WebContents,
  options: BrowserScreencastOptions
): Promise<BrowserScreencastSession> {
  if (webContents.isDestroyed()) {
    throw new BrowserError('browser_tab_not_found', 'Browser tab is no longer available')
  }

  const dbg = webContents.debugger
  const guestId = webContents.id
  let debuggerLease: ElectronDebuggerLease | null = null
  try {
    debuggerLease = acquireElectronDebugger(webContents, { screencast: true })
  } catch {
    throw new BrowserError(
      'browser_error',
      'Could not attach debugger. DevTools may already be open for this tab.'
    )
  }

  let closed = false
  let stopping = false
  let resolveDone!: () => void
  // Serializes viewport and frame-budget changes against the snapshot capture they trigger.
  let pendingUpdate = Promise.resolve()
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const isClosed = (): boolean => closed
  const isStopping = (): boolean => stopping
  const isInactive = (): boolean => closed || stopping
  const stopRequested = new AbortController()
  // Each lane encodes the page at its own budget; the stream's own session serves one of them.
  const lanes = new Set<BrowserScreencastLaneController>()

  const deviceMetrics = createBrowserScreencastDeviceMetrics(webContents, dbg, options, () => {
    void reemulateScheduler.reemulate('clamp').catch(() => {})
  })
  const readZoomFactor = (): number =>
    webContents.isDestroyed() || deviceMetrics.emulatesMobile() ? 1 : webContents.getZoomFactor()
  const viewport = createBrowserScreencastEmulatedViewport({
    webContents,
    options,
    deviceMetrics,
    onViewport: (next) => {
      for (const lane of lanes) {
        lane.setViewport(next)
      }
    },
    reemulate: (source) => reemulateScheduler.reemulate(source)
  })
  let pendingCapture: Promise<unknown> = Promise.resolve()
  const runExclusiveCapture = <T>(capture: () => Promise<T>): Promise<T> => {
    const next = pendingCapture.catch(() => {}).then(capture)
    pendingCapture = next
    return next
  }
  const enqueue = (work: () => Promise<void>): Promise<void> => {
    pendingUpdate = pendingUpdate.catch(() => {}).then(work)
    return pendingUpdate
  }

  const createLane = (
    cdpSessionId: string | undefined,
    budget: BrowserScreencastFrameBudget,
    viewers: BrowserScreencastLaneViewers
  ): BrowserScreencastLaneController => {
    const lane = createBrowserScreencastLane({
      webContents,
      dbg,
      cdpSessionId,
      options: { ...options, ...budget, ...viewport.getAppliedViewport(), ...viewers },
      isStreamClosed: isClosed,
      isStreamStopping: isStopping,
      streamStopSignal: stopRequested.signal,
      getResizeAbortSignal: () => reemulateScheduler.getResizeAbortSignal(),
      enqueue,
      readZoomFactor,
      applyDeviceMetricsOverride: viewport.applyDeviceMetricsOverride,
      isDeviceMetricsApplied: viewport.isApplied,
      invalidateDeviceMetrics: deviceMetrics.invalidate,
      runExclusiveCapture,
      observeGuestViewSize: viewport.observeGuestViewSize,
      sendPageCommand,
      onStopped: () => {
        lanes.delete(lane)
        if (cdpSessionId !== undefined) {
          releaseOrcaPageSession(webContents, cdpSessionId)
        }
      }
    })
    lanes.add(lane)
    return lane
  }
  const sendPageCommand = (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ): Promise<unknown> =>
    runDebuggerCommandWithTimeout(method, () =>
      sendGuestCdpCommand(webContents, method, params, sessionId)
    )
  const openLane = async (
    budget: BrowserScreencastFrameBudget,
    viewers: BrowserScreencastLaneViewers
  ): Promise<BrowserScreencastLane> => {
    let lane: BrowserScreencastLaneController | null = null
    await enqueue(async () => {
      if (closed || stopping) {
        throw new BrowserError('browser_error', 'Browser stream ended.')
      }
      const cdpSessionId = [...lanes].some((lane) => lane.cdpSessionId === undefined)
        ? await attachOrcaPageSession(webContents, (method, params, sessionId) =>
            sendGuestCdpCommand(webContents, method, params, sessionId)
          )
        : undefined
      if (cdpSessionId !== undefined && (closed || stopping)) {
        // Stop already ended the lanes it knew of; this session would outlive the stream.
        await detachOrcaPageSession(webContents, sendPageCommand, cdpSessionId)
        throw new BrowserError('browser_error', 'Browser stream ended.')
      }
      const opened = createLane(cdpSessionId, budget, viewers)
      lane = opened
      try {
        await opened.start()
      } catch (error) {
        opened.handle.stop()
        throw error
      }
      // A stop during start already queued this lane's teardown.
      if (closed || stopping) {
        throw new BrowserError('browser_error', 'Browser stream ended.')
      }
    })
    return lane!.handle
  }

  const reemulateScheduler = createBrowserScreencastReemulateScheduler({
    enqueue,
    isInactive,
    invalidateDeviceMetrics: deviceMetrics.invalidate,
    rollbackPendingViewport: viewport.rollbackPendingRequest,
    applyDeviceMetrics: (applyOpts) =>
      runExclusiveCapture(() => viewport.applyDeviceMetricsOverride(applyOpts)),
    getActiveLanes: () => Array.from(lanes).filter((lane) => !lane.isStopped())
  })

  const stopWatchingHostScale = options.watchHostDeviceScaleFactor?.(
    () => void reemulateScheduler.reemulate('clamp').catch(() => {})
  )
  const firstLane = createLane(undefined, options, {
    onFrame: options.onFrame,
    onLaneError: options.onLaneError,
    isViewerBacklogged: options.isViewerBacklogged
  })
  const handlePageEvent = createBrowserScreencastPageEventHandler({
    options,
    isClosed,
    isStopping,
    scheduleNavigationFrameCapture: () => {
      deviceMetrics.invalidateForNavigation()
      for (const lane of lanes) {
        lane.scheduleNavigationFrameCapture()
      }
    },
    openDialog: () => getBrowserJavaScriptDialog(webContents.id)
  })
  const handleMessage = (
    _event: unknown,
    method: string,
    params: unknown,
    sessionId?: string
  ): void => {
    if (method === 'Page.screencastFrame') {
      // Electron reports the stream's own session as an empty id.
      const laneSessionId = sessionId || undefined
      for (const lane of lanes) {
        if (lane.cdpSessionId === laneSessionId) {
          lane.handleFrame(params)
          return
        }
      }
      return
    }
    if (!sessionId) {
      handlePageEvent(method, params)
      // A live frame can cancel the navigation snapshot before the new document's viewport is read.
      if (method === 'Page.loadEventFired' && options.mobile && options.fitMobileViewport) {
        void reemulateScheduler.reemulate('clamp').catch(() => {})
      }
    }
  }

  const finish = (): void => {
    if (closed) {
      return
    }
    closed = true
    reemulateScheduler.dispose()
    for (const lane of Array.from(lanes)) {
      lane.close()
    }
    dbg.removeListener('message', handleMessage as never)
    dbg.removeListener('detach', handleDetach as never)
    deviceMetrics.dispose()
    stopWatchingDialogs()
    declineUnseenBrowserPrompt(guestId)
    stopWatchingHostScale?.()
    debuggerLease?.release()
    debuggerLease = null
    // Release after the debugger lease and wait for preset restoration before allowing a replacement stream.
    const hostReleased = viewport.releaseHostViewport()
    void (hostReleased ? hostReleased.finally(resolveDone) : resolveDone())
  }

  const handleDetach = (): void => {
    // Close before notifying owners that may call stop in response.
    finish()
    options.onError?.('Browser debugger detached while streaming.')
  }

  dbg.on('message', handleMessage as never)
  // The owner names the asking frame and turns away a second frame's dialog before viewers see it.
  const stopWatchingDialogs = watchBrowserJavaScriptDialogs(webContents.id, {
    opened: (dialog) => {
      if (!isInactive()) {
        options.onEvent?.(browserScreencastDialogEvent(dialog))
      }
    },
    // CDP reports no close for a prompt(), which Chromium never opened.
    closed: () => {
      if (!isInactive()) {
        options.onEvent?.({ type: 'dialogClosed' })
      }
    }
  })
  dbg.on('detach', handleDetach as never)

  try {
    await deviceMetrics.enablePageAndApply(() =>
      viewport.applyInitialDeviceMetrics(() => closed || stopping)
    )
    if (closed || stopping) {
      throw new BrowserError('browser_error', 'Browser stream ended.')
    }
    await firstLane.start()
    // Hidden embedders may stop compositing; a page still awaiting its first response has nothing to paint yet.
    let noFrameTimer: ReturnType<typeof setTimeout> | undefined
    const loadSettled =
      isInactive() || webContents.isDestroyed()
        ? Promise.resolve()
        : (guestLoads.get(webContents) ?? waitForBrowserGuestLoad(webContents)).catch(() => {})
    void loadSettled.then(() => {
      if (closed || stopping) {
        return
      }
      noFrameTimer = setTimeout(() => {
        if (!closed && !stopping && ![firstLane, ...lanes].some((lane) => lane.getSeq() > 0)) {
          options.onError?.(options.noFrameMessage?.() ?? 'Browser stream timed out.')
        }
      }, NO_FRAME_TIMEOUT_MS)
    })
    void done.then(() => clearTimeout(noFrameTimer))
  } catch (error) {
    if (deviceMetrics.isOverridden()) {
      await deviceMetrics.clear().catch(() => {})
    }
    finish()
    await done
    throw new BrowserError(
      'browser_error',
      error instanceof Error ? error.message : 'Failed to start browser screencast.'
    )
  }

  return {
    updateViewport: (requested: BrowserScreencastViewport) => {
      if (isInactive()) {
        return Promise.resolve()
      }
      viewport.request(requested)
      return reemulateScheduler.reemulate('viewer')
    },
    isViewportApplied: viewport.isApplied,
    emitCleanFrame: (cleanMark, cleanOptions) =>
      emitCleanFrameAcrossLanes(lanes, isInactive, stopRequested.signal, cleanMark, cleanOptions),
    firstLane: firstLane.handle,
    openLane,
    stop: () => {
      if (isInactive()) {
        return
      }
      stopping = true
      stopRequested.abort()
      reemulateScheduler.dispose()
      for (const lane of Array.from(lanes)) {
        lane.handle.stop()
      }
      void enqueue(async () => {
        // Dismiss before releasing this CDP session; a replacement may block while the dialog is open.
        answerBrowserJavaScriptDialog(webContents.id, { accept: false, promptText: '' })
        if (deviceMetrics.isOverridden()) {
          // Wait for any in-flight capture (e.g. navigation/secondary-lane) before clearing offscreen metrics.
          await runExclusiveCapture(() => deviceMetrics.clear()).catch(() => {})
        }
      }).finally(finish)
    },
    done
  }
}
