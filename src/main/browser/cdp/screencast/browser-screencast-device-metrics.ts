import type { Debugger, WebContents } from 'electron'
import {
  runDebuggerCommandWithTimeout,
  sendDebuggerCommand
} from './browser-screencast-debugger-command'
import { changeOffscreenPageViewport } from '../../backends/offscreen-page-viewport-capture-gate'
import { readGuestDeviceMetricsEpoch, sendGuestCdpCommand } from '../debugger/guest-cdp-command'
import type {
  BrowserScreencastOptions,
  BrowserScreencastViewport
} from './browser-screencast-stream-types'
import { positiveInteger, positiveNumber } from './browser-screencast-viewport-fit'

export type BrowserScreencastDeviceMetrics = {
  apply: () => Promise<void>
  enablePageAndApply: () => Promise<void>
  clear: () => Promise<void>
  invalidate: () => void
  dispose: () => void
  isOverridden: () => boolean
  /** True when `viewport` matches the last metrics applied at the current guest device-metrics epoch. */
  isApplied: (viewport: BrowserScreencastViewport) => boolean
  /** Chromium's mobile emulation cancels page zoom, so frames must not report it. */
  emulatesMobile: () => boolean
}

type AppliedDeviceMetrics = {
  width: number
  height: number
  deviceScaleFactor: number
  mobile: boolean
}

export function createBrowserScreencastDeviceMetrics(
  webContents: WebContents,
  dbg: Debugger,
  options: BrowserScreencastOptions
): BrowserScreencastDeviceMetrics {
  let deviceMetricsOverridden = false
  let mobileEmulated = false
  let appliedMetrics: AppliedDeviceMetrics | null = null
  let appliedEpoch = -1
  let metricsGeneration = 0
  const sendViewportCommand = (method: string, params: Record<string, unknown>): Promise<unknown> =>
    runDebuggerCommandWithTimeout(method, () => sendGuestCdpCommand(webContents, method, params))

  const clearAppliedMetrics = (): void => {
    metricsGeneration++
    appliedMetrics = null
    appliedEpoch = -1
  }
  const invalidate = (): void => {
    clearAppliedMetrics()
  }
  const onStartNavigation = (
    _event: unknown,
    _url: string,
    isInPlace: boolean,
    isMainFrame: boolean
  ): void => {
    if (isMainFrame && !isInPlace) {
      clearAppliedMetrics()
    }
  }
  const onRenderProcessGone = (): void => {
    clearAppliedMetrics()
  }
  const canListen =
    typeof webContents.on === 'function' && typeof webContents.removeListener === 'function'
  if (canListen) {
    webContents.on('did-start-navigation', onStartNavigation)
    webContents.on('render-process-gone', onRenderProcessGone)
  }

  const dispose = (): void => {
    clearAppliedMetrics()
    if (canListen && !webContents.isDestroyed()) {
      webContents.removeListener('did-start-navigation', onStartNavigation)
      webContents.removeListener('render-process-gone', onRenderProcessGone)
    }
  }

  const clearDeviceMetricsOverride = async (): Promise<void> => {
    clearAppliedMetrics()
    if (webContents.isDestroyed() || !dbg.isAttached()) {
      deviceMetricsOverridden = false
      mobileEmulated = false
      return
    }
    await changeOffscreenPageViewport(webContents, () =>
      sendDebuggerCommand(dbg, 'Emulation.clearDeviceMetricsOverride')
    )
    deviceMetricsOverridden = false
    mobileEmulated = false
  }

  const isApplied = (viewport: BrowserScreencastViewport): boolean => {
    const viewportWidth = positiveInteger(viewport.viewportWidth)
    const viewportHeight = positiveInteger(viewport.viewportHeight)
    if (!viewportWidth || !viewportHeight) {
      return false
    }
    const deviceScaleFactor = positiveNumber(viewport.deviceScaleFactor) ?? 1
    const mobile = viewport.mobile === true
    return (
      deviceMetricsOverridden &&
      appliedMetrics !== null &&
      appliedEpoch === readGuestDeviceMetricsEpoch(webContents) &&
      appliedMetrics.width === viewportWidth &&
      appliedMetrics.height === viewportHeight &&
      appliedMetrics.deviceScaleFactor === deviceScaleFactor &&
      appliedMetrics.mobile === mobile
    )
  }

  const applyDeviceMetricsOverride = async (): Promise<void> => {
    const viewportWidth = positiveInteger(options.viewportWidth)
    const viewportHeight = positiveInteger(options.viewportHeight)
    if (!viewportWidth || !viewportHeight) {
      if (deviceMetricsOverridden) {
        await clearDeviceMetricsOverride()
      }
      return
    }
    if (isApplied(options)) {
      return
    }
    const deviceScaleFactor = positiveNumber(options.deviceScaleFactor) ?? 1
    const mobile = options.mobile === true
    const localGeneration = metricsGeneration
    const epochBefore = readGuestDeviceMetricsEpoch(webContents)
    // Navigation can drop emulation; restore client viewport metrics before fallback captures.
    // Pipeline both Emulation commands on the same CDP session (Chromium executes them in arrival order).
    const setMetrics = sendViewportCommand('Emulation.setDeviceMetricsOverride', {
      width: viewportWidth,
      height: viewportHeight,
      deviceScaleFactor,
      mobile
    })
    const setVisibleSize = sendViewportCommand('Emulation.setVisibleSize', {
      width: viewportWidth,
      height: viewportHeight
    }).catch(() => {})
    await Promise.all([setMetrics, setVisibleSize])
    mobileEmulated = mobile
    deviceMetricsOverridden = true
    const epochAfter = readGuestDeviceMetricsEpoch(webContents)
    // Each of the two viewport commands bumps the epoch once; any higher delta means another writer intervened.
    if (localGeneration === metricsGeneration && epochAfter === epochBefore + 2) {
      appliedEpoch = epochAfter
      appliedMetrics = {
        width: viewportWidth,
        height: viewportHeight,
        deviceScaleFactor,
        mobile
      }
    }
  }

  const enablePageAndApply = async (): Promise<void> => {
    // Wait for both before throwing so startup catch observes any applied metrics and clears them.
    const settled = await Promise.allSettled([
      sendDebuggerCommand(dbg, 'Page.enable'),
      applyDeviceMetricsOverride()
    ])
    const failed = settled.find((item) => item.status === 'rejected')
    if (failed) {
      throw failed.reason
    }
  }

  return {
    apply: applyDeviceMetricsOverride,
    enablePageAndApply,
    clear: clearDeviceMetricsOverride,
    invalidate,
    dispose,
    isOverridden: () => deviceMetricsOverridden,
    isApplied,
    emulatesMobile: () => mobileEmulated
  }
}
