import type { BrowserWindow } from 'electron'
import type { MainWindowLaunchFailedReason } from '../../../shared/telemetry/schemas/telemetry-app-event-schemas'
import { systemPowerGeneration } from '../../power/system-power-lifecycle'
import { track } from '../../telemetry/client'
import { isHostStoppingOrShuttingDown, onHostShutdown } from '../quit/host-shutdown-state'

export const MAIN_WINDOW_LAUNCH_TIMEOUT_MS = 20_000
export const MAIN_WINDOW_LAUNCH_LATE_GRACE_MS = 5_000

const BREADCRUMB_CHANNEL = 'crashReports:recordBreadcrumb'
const MOUNTED_BREADCRUMB = 'renderer_app_mounted'
const ERR_ABORTED = -3

export type WatchMainWindowLaunchOptions = {
  isQuitting?: () => boolean
  timeoutMs?: number
  lateGraceMs?: number
  now?: () => number
  getPowerGeneration?: () => number
  onShutdown?: (listener: () => void) => () => void
  reportFailure?: (reason: MainWindowLaunchFailedReason) => void
}

/** Watches the launch's first main window once and reports why it failed to appear within 20 s. */
export function watchMainWindowLaunch(
  window: BrowserWindow,
  options: WatchMainWindowLaunchOptions = {}
): () => void {
  const webContents = window.webContents
  if (window.isDestroyed() || !webContents || webContents.isDestroyed() || !webContents.ipc?.on) {
    return () => {}
  }

  const timeoutMs = options.timeoutMs ?? MAIN_WINDOW_LAUNCH_TIMEOUT_MS
  const lateGraceMs = options.lateGraceMs ?? MAIN_WINDOW_LAUNCH_LATE_GRACE_MS
  const now = options.now ?? (() => performance.now())
  const getPowerGeneration = options.getPowerGeneration ?? systemPowerGeneration
  const isQuitting = () => isHostStoppingOrShuttingDown() || options.isQuitting?.() === true
  const reportFailure =
    options.reportFailure ?? ((reason) => void track('main_window_launch_failed', { reason }))

  let settled = false
  let rendererGone = false
  let loadFailed = false
  let pageLoaded = false
  let appMounted = false
  let readyToShow = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let armedAt = 0
  let armedPowerGeneration = 0

  const failureReason = (): MainWindowLaunchFailedReason | null => {
    if (rendererGone) {
      return 'renderer_gone'
    }
    if (loadFailed) {
      return 'load_failed'
    }
    if (!pageLoaded) {
      return 'page_never_loaded'
    }
    if (!appMounted) {
      return 'app_not_started'
    }
    if (!readyToShow) {
      return 'not_painted'
    }
    return null
  }

  let unsubscribeShutdown = () => {}

  const dispose = (): void => {
    if (settled) {
      return
    }
    settled = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    unsubscribeShutdown()
    if (!window.isDestroyed()) {
      window.off('ready-to-show', onReadyToShow)
      window.off('closed', dispose)
    }
    if (!webContents.isDestroyed()) {
      webContents.off('destroyed', dispose)
      webContents.off('did-start-navigation', onNavigationStart)
      webContents.off('did-fail-load', onDidFailLoad)
      webContents.off('did-finish-load', onDidFinishLoad)
      webContents.off('render-process-gone', onRendererProcessGone)
      webContents.ipc.removeListener(BREADCRUMB_CHANNEL, onBreadcrumb)
    }
  }

  const checkSuccess = (): void => {
    if (appMounted && readyToShow) {
      dispose()
    }
  }

  const onReadyToShow = (): void => {
    readyToShow = true
    checkSuccess()
  }

  const onBreadcrumb = (_event: unknown, args?: { name?: unknown }): void => {
    if (args !== null && typeof args === 'object' && args.name === MOUNTED_BREADCRUMB) {
      appMounted = true
      checkSuccess()
    }
  }

  const onNavigationStart = (details?: {
    isMainFrame?: boolean
    isSameDocument?: boolean
  }): void => {
    if (!details?.isMainFrame || details.isSameDocument) {
      return
    }
    rendererGone = false
    loadFailed = false
    pageLoaded = false
    appMounted = false
  }

  const onDidFailLoad = (
    _event: unknown,
    errorCode: number,
    errorDescription: string,
    _validatedURL: string,
    isMainFrame: boolean
  ): void => {
    if (isMainFrame && errorCode !== ERR_ABORTED && errorDescription !== 'ERR_ABORTED') {
      loadFailed = true
    }
  }

  const onDidFinishLoad = (): void => {
    if (!loadFailed) {
      pageLoaded = true
    }
  }

  const onRendererProcessGone = (): void => {
    rendererGone = true
  }

  const onTimeout = (): void => {
    timer = null
    if (settled) {
      return
    }
    if (window.isDestroyed() || isQuitting()) {
      dispose()
      return
    }
    if (
      getPowerGeneration() !== armedPowerGeneration ||
      now() - armedAt > timeoutMs + lateGraceMs
    ) {
      armTimer()
      return
    }
    const reason = failureReason()
    dispose()
    if (reason) {
      reportFailure(reason)
    }
  }

  const armTimer = (): void => {
    armedAt = now()
    armedPowerGeneration = getPowerGeneration()
    timer = setTimeout(onTimeout, timeoutMs)
    timer.unref?.()
  }

  window.on('ready-to-show', onReadyToShow)
  window.on('closed', dispose)
  webContents.on('destroyed', dispose)
  webContents.on('did-start-navigation', onNavigationStart)
  webContents.on('did-fail-load', onDidFailLoad)
  webContents.on('did-finish-load', onDidFinishLoad)
  webContents.on('render-process-gone', onRendererProcessGone)
  webContents.ipc.on(BREADCRUMB_CHANNEL, onBreadcrumb)
  unsubscribeShutdown = (options.onShutdown ?? onHostShutdown)(dispose)
  if (!settled) {
    armTimer()
  }

  return dispose
}
