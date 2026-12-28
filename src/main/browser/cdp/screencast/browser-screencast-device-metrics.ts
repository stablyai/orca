import {
  clearGuestCdpInputScale,
  guestOwner,
  ownsGuestCdpMetrics,
  recoverGuestCdpScale,
  type Owner
} from '../debugger/guest-cdp-input-scale'
import type { Debugger, WebContents } from 'electron'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  DEBUGGER_COMMAND_TIMEOUT_MS,
  runDebuggerCommandWithTimeout,
  sendDebuggerCommand
} from './browser-screencast-debugger-command'
import {
  readGuestDeviceMetricsEpoch,
  clearGuestViewportMetrics,
  sendGuestViewportMetricsCommands
} from '../debugger/guest-cdp-command'
import { waitForOffscreenCaptureBeforeViewportChange } from './browser-screencast-offscreen-capture'
import type {
  BrowserScreencastOptions,
  BrowserScreencastViewport
} from './browser-screencast-stream-types'
import { positiveInteger, positiveNumber } from './browser-screencast-viewport-fit'
import {
  screencastHostViewportScale,
  screencastHostViewportSize
} from './browser-screencast-guest-view-limit'

const MOBILE_VIEWPORT_WORLD_ID = 1_214

// Chromium defaults to a 980px layout without a viewport tag. Keep the pane width without editing the page.
async function needsPaneWidth(webContents: WebContents): Promise<boolean> {
  if (!/^(?:https?|file):/.test(webContents.getURL())) {
    return false
  }
  const result = await webContents.executeJavaScriptInIsolatedWorld(MOBILE_VIEWPORT_WORLD_ID, [
    {
      code: `document.contentType === 'text/html' && document.readyState !== 'loading' &&
        !document.querySelector('meta[name="viewport" i]')`
    }
  ])
  return result === true
}

export type BrowserScreencastDeviceMetricsApplyOptions = {
  deadlineAt?: number
  isCancelled?: () => boolean
}

export type BrowserScreencastDeviceMetrics = {
  /** Returns true when the target viewport was applied (or cleared) with no concurrent writer or navigation/renderer invalidation. */
  apply: (opts?: BrowserScreencastDeviceMetricsApplyOptions) => Promise<boolean>
  enablePageAndApply: (applyMetrics?: () => Promise<boolean>) => Promise<void>
  clear: (deadlineAt?: number) => Promise<void>
  /** Invalidates the local applied-metrics cache and an in-flight confirmation. */
  invalidate: () => void
  /** Invalidates both the local cache and any in-flight viewport confirm after navigation or renderer loss. */
  invalidateForNavigation: () => void
  dispose: () => void
  isOverridden: () => boolean
  /** True when `viewport` matches the last metrics applied at the current guest device-metrics epoch. */
  isApplied: (viewport: BrowserScreencastViewport) => boolean
  /** Chromium's mobile emulation cancels page zoom, so frames must not report it. */
  emulatesMobile: () => boolean
  hostViewportScale: () => number
}

type AppliedDeviceMetrics = {
  hostViewportScale: number
  hostDeviceScaleFactor: number
  width: number
  height: number
  deviceScaleFactor: number
  mobile: boolean
  fitMobileViewport?: boolean
}

export function createBrowserScreencastDeviceMetrics(
  webContents: WebContents,
  dbg: Debugger,
  options: BrowserScreencastOptions,
  onViewportDetected: () => void
): BrowserScreencastDeviceMetrics {
  const owner: Owner = {
    recover: function recover(isCurrent, sharedReset) {
      let firstClear = false
      const clear = (): Promise<void> =>
        clearGuestViewportMetrics(
          webContents,
          undefined,
          isCurrent,
          owner,
          sharedReset,
          () => (firstClear = true)
        )
      void waitForOffscreenCaptureBeforeViewportChange(webContents)
        .then((settled) => (settled ? clear() : undefined))
        .catch(() => {})
        .finally(() => {
          if (firstClear) {
            owner.recover = recover
            recoverGuestCdpScale(webContents)
          }
        })
    }
  }
  let mobileEmulated = false
  let appliedMetrics: AppliedDeviceMetrics | null = null
  let appliedEpoch = -1
  let metricsGeneration = 0
  let navigationInvalidationEpoch = 0
  let paneWidthProbe: Promise<boolean> | null = null

  const clearAppliedMetrics = (): void => {
    metricsGeneration++
    appliedMetrics = null
    appliedEpoch = -1
  }
  const invalidate = (): void => {
    clearAppliedMetrics()
  }
  const invalidateForNavigation = (): void => {
    navigationInvalidationEpoch++
    paneWidthProbe = null
    clearAppliedMetrics()
  }
  const onStartNavigation = (
    details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (details.isMainFrame && !details.isSameDocument) {
      invalidateForNavigation()
    }
  }
  const onDidNavigate = (): void => {
    invalidateForNavigation()
  }
  const onRenderProcessGone = (): void => {
    invalidateForNavigation()
  }
  const canListen =
    typeof webContents.on === 'function' && typeof webContents.removeListener === 'function'
  if (canListen) {
    webContents.on('did-start-navigation', onStartNavigation)
    webContents.on('did-navigate', onDidNavigate)
    webContents.on('render-process-gone', onRenderProcessGone)
  }

  const dispose = (): void => {
    invalidateForNavigation()
    owner.disposed = true
    recoverGuestCdpScale(webContents)
    if (!dbg.isAttached()) {
      clearGuestCdpInputScale(webContents)
    }
    if (canListen && !webContents.isDestroyed()) {
      webContents.removeListener('did-start-navigation', onStartNavigation)
      webContents.removeListener('did-navigate', onDidNavigate)
      webContents.removeListener('render-process-gone', onRenderProcessGone)
    }
  }

  const commandTimeoutMsFor = (deadlineAt?: number): number | undefined =>
    deadlineAt === undefined
      ? undefined
      : Math.min(DEBUGGER_COMMAND_TIMEOUT_MS, deadlineAt - Date.now())

  const clearDeviceMetricsOverride = async (
    opts?: BrowserScreencastDeviceMetricsApplyOptions
  ): Promise<boolean> => {
    const ownsAtClear = (): boolean => guestOwner(webContents) === owner
    clearAppliedMetrics()
    if (webContents.isDestroyed() || !dbg.isAttached()) {
      mobileEmulated = false
      return true
    }
    const epochBefore = readGuestDeviceMetricsEpoch(webContents)
    const captureSettled = await waitForOffscreenCaptureBeforeViewportChange(
      webContents,
      opts?.deadlineAt
    )
    if (opts?.isCancelled?.()) {
      return false
    }
    if (!captureSettled) {
      throw new Error('Timed out while running Emulation.clearDeviceMetricsOverride.')
    }
    if (webContents.isDestroyed() || !dbg.isAttached()) {
      mobileEmulated = false
      return true
    }
    const deadlineAt = opts?.deadlineAt
    await runDebuggerCommandWithTimeout(
      'Emulation.clearDeviceMetricsOverride',
      () => clearGuestViewportMetrics(webContents, deadlineAt, ownsAtClear, owner),
      commandTimeoutMsFor(deadlineAt)
    )
    if (readGuestDeviceMetricsEpoch(webContents) !== epochBefore) {
      return false
    }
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
      guestOwner(webContents) === owner &&
      appliedMetrics !== null &&
      appliedEpoch === readGuestDeviceMetricsEpoch(webContents) &&
      appliedMetrics.width === viewportWidth &&
      appliedMetrics.height === viewportHeight &&
      appliedMetrics.hostDeviceScaleFactor === (options.readHostDeviceScaleFactor?.() ?? 1) &&
      appliedMetrics.deviceScaleFactor === deviceScaleFactor &&
      appliedMetrics.mobile === mobile &&
      appliedMetrics.fitMobileViewport === viewport.fitMobileViewport
    )
  }

  const applyDeviceMetricsOverride = async (
    opts?: BrowserScreencastDeviceMetricsApplyOptions
  ): Promise<boolean> => {
    const viewportWidth = positiveInteger(options.viewportWidth)
    const viewportHeight = positiveInteger(options.viewportHeight)
    if (!viewportWidth || !viewportHeight) {
      if (ownsGuestCdpMetrics(webContents, owner)) {
        return clearDeviceMetricsOverride(opts)
      }
      return true
    }
    if (isApplied(options)) {
      return true
    }
    const deviceScaleFactor = positiveNumber(options.deviceScaleFactor) ?? 1
    const mobile = options.mobile === true
    const fitMobileViewport = options.fitMobileViewport
    const localNavigationEpoch = navigationInvalidationEpoch
    const probe =
      mobile && fitMobileViewport ? (paneWidthProbe ??= needsPaneWidth(webContents)) : null
    const fitPane = probe ? await withTimeout<boolean | null>(probe, 100, null) : false
    const emulateMobile = mobile && !fitPane
    const captureSettled = await waitForOffscreenCaptureBeforeViewportChange(
      webContents,
      opts?.deadlineAt
    )
    if (opts?.isCancelled?.() || localNavigationEpoch !== navigationInvalidationEpoch) {
      return false
    }
    if (!captureSettled) {
      throw new Error('Timed out while running Emulation.setDeviceMetricsOverride.')
    }
    const commandTimeoutMs = commandTimeoutMsFor(opts?.deadlineAt)
    if (commandTimeoutMs !== undefined && commandTimeoutMs <= 0) {
      throw new Error('Timed out while running Emulation.setDeviceMetricsOverride.')
    }
    const hostDeviceScaleFactor = options.readHostDeviceScaleFactor?.() ?? 1
    const viewport = { viewportWidth, viewportHeight, deviceScaleFactor, mobile }
    const hostViewportScale = screencastHostViewportScale(viewport, hostDeviceScaleFactor)
    const hostViewportSize = screencastHostViewportSize(viewport, hostDeviceScaleFactor)!
    const localGeneration = metricsGeneration
    const epochBefore = readGuestDeviceMetricsEpoch(webContents)
    // Navigation can drop emulation; restore client viewport metrics before fallback captures.
    await runDebuggerCommandWithTimeout(
      'Emulation.setDeviceMetricsOverride',
      () =>
        sendGuestViewportMetricsCommands(
          webContents,
          {
            width: viewportWidth,
            height: viewportHeight,
            deviceScaleFactor,
            mobile: emulateMobile,
            // Scale the view without pinning its viewport to the document origin.
            scale: hostViewportScale
          },
          hostViewportSize,
          opts?.deadlineAt,
          owner
        ),
      commandTimeoutMs
    )
    mobileEmulated = emulateMobile
    const epochAfter = readGuestDeviceMetricsEpoch(webContents)
    const noConcurrentWriter = epochAfter === epochBefore + 1
    const noNavigationInvalidation =
      localNavigationEpoch === navigationInvalidationEpoch &&
      !webContents.isDestroyed() &&
      !webContents.isCrashed?.() &&
      dbg.isAttached()
    const confirmed =
      noConcurrentWriter &&
      noNavigationInvalidation &&
      localGeneration === metricsGeneration &&
      hostDeviceScaleFactor === (options.readHostDeviceScaleFactor?.() ?? 1)
    // The viewport batch bumps the epoch once; any higher delta means another writer intervened.
    if (confirmed) {
      appliedEpoch = epochAfter
      appliedMetrics = {
        hostViewportScale,
        hostDeviceScaleFactor,
        width: viewportWidth,
        height: viewportHeight,
        deviceScaleFactor,
        mobile,
        fitMobileViewport
      }
      if (probe && fitPane === null) {
        // Start streaming on time. A late result can only refit this document and request.
        const provisional = appliedMetrics
        void probe
          .then((fit) => {
            if (fit && appliedMetrics === provisional && !opts?.isCancelled?.()) {
              invalidate()
              onViewportDetected()
            }
          })
          .catch(() => {
            if (paneWidthProbe === probe) {
              paneWidthProbe = null
            }
          })
      }
    }
    return confirmed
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
    clear: async (deadlineAt?: number) => {
      await clearDeviceMetricsOverride(deadlineAt === undefined ? undefined : { deadlineAt })
    },
    invalidate,
    invalidateForNavigation,
    dispose,
    isOverridden: () => ownsGuestCdpMetrics(webContents, owner),
    isApplied,
    emulatesMobile: () => mobileEmulated,
    hostViewportScale: () => appliedMetrics?.hostViewportScale ?? 1
  }
}
