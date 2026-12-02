import type { Debugger, WebContents } from 'electron'
import {
  runDebuggerCommandWithTimeout,
  sendDebuggerCommand
} from './browser-screencast-debugger-command'
import { changeOffscreenPageViewport } from '../../backends/offscreen-page-viewport-capture-gate'
import {
  readGuestDeviceMetricsEpoch,
  sendGuestViewportMetricsCommands
} from '../debugger/guest-cdp-command'
import { waitForOffscreenCaptureBeforeViewportChange } from './browser-screencast-offscreen-capture'
import type {
  BrowserScreencastOptions,
  BrowserScreencastViewport
} from './browser-screencast-stream-types'
import { positiveInteger, positiveNumber } from './browser-screencast-viewport-fit'

export type BrowserScreencastDeviceMetrics = {
  /** Returns true when the target viewport was applied (or cleared) with no concurrent epoch writer. */
  apply: () => Promise<boolean>
  enablePageAndApply: (applyMetrics?: () => Promise<boolean>) => Promise<void>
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

  const clearDeviceMetricsOverride = async (): Promise<boolean> => {
    clearAppliedMetrics()
    if (webContents.isDestroyed() || !dbg.isAttached()) {
      deviceMetricsOverridden = false
      mobileEmulated = false
      return true
    }
    const epochBefore = readGuestDeviceMetricsEpoch(webContents)
    await waitForOffscreenCaptureBeforeViewportChange(webContents)
    if (webContents.isDestroyed() || !dbg.isAttached()) {
      deviceMetricsOverridden = false
      mobileEmulated = false
      return true
    }
    await changeOffscreenPageViewport(webContents, () =>
      sendDebuggerCommand(dbg, 'Emulation.clearDeviceMetricsOverride')
    )
    if (readGuestDeviceMetricsEpoch(webContents) !== epochBefore) {
      return false
    }
    deviceMetricsOverridden = false
    mobileEmulated = false
    return true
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

  const applyDeviceMetricsOverride = async (): Promise<boolean> => {
    const viewportWidth = positiveInteger(options.viewportWidth)
    const viewportHeight = positiveInteger(options.viewportHeight)
    if (!viewportWidth || !viewportHeight) {
      if (deviceMetricsOverridden) {
        return clearDeviceMetricsOverride()
      }
      return true
    }
    if (isApplied(options)) {
      return true
    }
    const deviceScaleFactor = positiveNumber(options.deviceScaleFactor) ?? 1
    const mobile = options.mobile === true
    await waitForOffscreenCaptureBeforeViewportChange(webContents)
    const localGeneration = metricsGeneration
    const epochBefore = readGuestDeviceMetricsEpoch(webContents)
    // Navigation can drop emulation; restore client viewport metrics before fallback captures.
    await runDebuggerCommandWithTimeout('Emulation.setDeviceMetricsOverride', () =>
      sendGuestViewportMetricsCommands(
        webContents,
        {
          width: viewportWidth,
          height: viewportHeight,
          deviceScaleFactor,
          mobile
        },
        {
          width: viewportWidth,
          height: viewportHeight
        }
      )
    )
    mobileEmulated = mobile
    deviceMetricsOverridden = true
    const epochAfter = readGuestDeviceMetricsEpoch(webContents)
    const noConcurrentWriter = epochAfter === epochBefore + 1
    // The viewport batch bumps the epoch once; any higher delta means another writer intervened.
    if (localGeneration === metricsGeneration && noConcurrentWriter) {
      appliedEpoch = epochAfter
      appliedMetrics = {
        width: viewportWidth,
        height: viewportHeight,
        deviceScaleFactor,
        mobile
      }
    }
    return noConcurrentWriter
  }

  const enablePageAndApply = async (
    applyMetrics: () => Promise<boolean> = applyDeviceMetricsOverride
  ): Promise<void> => {
    // Wait for both before throwing so startup catch observes any applied metrics and clears them.
    const settled = await Promise.allSettled([
      sendDebuggerCommand(dbg, 'Page.enable'),
      applyMetrics()
    ])
    const failed = settled.find((item) => item.status === 'rejected')
    if (failed) {
      throw failed.reason
    }
  }

  return {
    apply: applyDeviceMetricsOverride,
    enablePageAndApply,
    clear: async () => {
      await clearDeviceMetricsOverride()
    },
    invalidate,
    dispose,
    isOverridden: () => deviceMetricsOverridden,
    isApplied,
    emulatesMobile: () => mobileEmulated
  }
}
