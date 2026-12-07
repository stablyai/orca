import type { WebContents } from 'electron'
import { BrowserError } from '../../browser-error'
import {
  acquireElectronDebugger,
  type ElectronDebuggerLease
} from '../debugger/electron-debugger-lease'
import {
  browserScreencastDialogEvent,
  createBrowserScreencastMessageHandler,
  createBrowserScreencastPageEventHandler
} from './browser-screencast-cdp-events'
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
  getBrowserJavaScriptDialog,
  onBrowserJavaScriptDialogOpened
} from '../../guest-lifecycle/prompts/browser-javascript-dialogs'
import { captureExternalDriveProvenance } from '../../guest-lifecycle/prompts/browser-external-app-guest-state'
import { createBrowserScreencastEmulatedViewport } from './browser-screencast-emulated-viewport'
import { createBrowserScreencastReemulateScheduler } from './browser-screencast-reemulate-scheduler'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastLane,
  BrowserScreencastLaneViewers,
  BrowserScreencastOptions,
  BrowserScreencastSession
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
  let debuggerLease: ElectronDebuggerLease | null = null
  try {
    debuggerLease = acquireElectronDebugger(webContents)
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

  // Whoever starts the stream asked for its first viewport; later changes name their own sender.
  const initialProvenance = captureExternalDriveProvenance()
  const deviceMetrics = createBrowserScreencastDeviceMetrics(webContents, dbg, options)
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
    reemulate: (source) => reemulateScheduler.reemulate(source),
    initialProvenance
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
  const rootLaneIsFree = (): boolean =>
    !Array.from(lanes).some((lane) => lane.cdpSessionId === undefined)
  const openLane = async (
    budget: BrowserScreencastFrameBudget,
    viewers: BrowserScreencastLaneViewers
  ): Promise<BrowserScreencastLane> => {
    let lane: BrowserScreencastLaneController | null = null
    await enqueue(async () => {
      if (closed || stopping) {
        throw new BrowserError('browser_error', 'Browser stream ended.')
      }
      const cdpSessionId = rootLaneIsFree()
        ? undefined
        : await attachOrcaPageSession(webContents, (method, params, sessionId) =>
            sendGuestCdpCommand(webContents, method, params, sessionId)
          )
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
      runExclusiveCapture(() =>
        viewport.applyDeviceMetricsOverride({ ...applyOpts, includeRequestProvenance: true })
      ),
    getActiveLanes: () => Array.from(lanes).filter((lane) => !lane.isStopped())
  })

  const firstLane = createLane(undefined, options, {
    onFrame: options.onFrame,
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
  const handleMessage = createBrowserScreencastMessageHandler(lanes, handlePageEvent)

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
    debuggerLease?.release()
    debuggerLease = null
    resolveDone()
  }

  const handleDetach = (): void => {
    // Close before notifying owners that may call stop in response.
    finish()
    options.onError?.('Browser debugger detached while streaming.')
  }

  dbg.on('message', handleMessage as never)
  // The owner names the asking frame and turns away a second frame's dialog before viewers see it.
  const stopWatchingDialogs = onBrowserJavaScriptDialogOpened(webContents.id, (dialog) => {
    if (!isClosed() && !isStopping()) {
      options.onEvent?.(browserScreencastDialogEvent(dialog))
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
    // Hidden embedders may stop compositing without producing a frame.
    const noFrameTimer = setTimeout(() => {
      if (!closed && !stopping && ![firstLane, ...lanes].some((lane) => lane.getSeq() > 0)) {
        options.onError?.(options.noFrameMessage?.() ?? 'Browser stream timed out.')
      }
    }, NO_FRAME_TIMEOUT_MS)
    void done.then(() => clearTimeout(noFrameTimer))
  } catch (error) {
    if (deviceMetrics.isOverridden()) {
      await deviceMetrics.clear(undefined, initialProvenance).catch(() => {})
    }
    finish()
    throw new BrowserError(
      'browser_error',
      error instanceof Error ? error.message : 'Failed to start browser screencast.'
    )
  }

  return {
    updateViewport: (requested, provenance) => {
      if (isInactive()) {
        return Promise.resolve()
      }
      viewport.request(requested, provenance)
      return reemulateScheduler.reemulate('viewer')
    },
    isViewportApplied: viewport.isApplied,
    emitCleanFrame: (cleanMark) => {
      if (!isInactive()) {
        for (const lane of lanes) {
          void lane.emitCleanFrame(cleanMark).catch(() => {})
        }
      }
    },
    firstLane: firstLane.handle,
    openLane,
    // A viewer's stop names its sender, even run outside its call; a host teardown marks nothing.
    stop: (provenance) => {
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
        answerBrowserJavaScriptDialog(
          webContents.id,
          { accept: false, promptText: '' },
          { provenance }
        )
        if (deviceMetrics.isOverridden()) {
          // Wait for any in-flight capture (e.g. navigation/secondary-lane) before clearing offscreen metrics.
          await runExclusiveCapture(() => deviceMetrics.clear(undefined, provenance)).catch(
            () => {}
          )
        }
      }).finally(finish)
    },
    done
  }
}
