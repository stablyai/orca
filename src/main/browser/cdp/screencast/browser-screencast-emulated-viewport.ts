import type { WebContents } from 'electron'
import type { BrowserScreencastFrameMetadata } from '../../../../shared/browser/screencast/browser-screencast-protocol'
import type { BrowserScreencastDeviceMetrics } from './browser-screencast-device-metrics'
import {
  clampScreencastViewportToGuestView,
  isEmbedderSizedScreencastGuest,
  readScreencastGuestViewSize,
  type BrowserScreencastGuestViewSize
} from './browser-screencast-guest-view-limit'
import type {
  BrowserScreencastOptions,
  BrowserScreencastViewport
} from './browser-screencast-stream-types'
import type { BrowserScreencastLaneController } from './browser-screencast-lane'

export type BrowserScreencastReemulateScheduler = {
  reemulate: () => Promise<void>
  getResizeAbortSignal: () => AbortSignal
}

/** Coalesces viewport re-emulation bursts to latest-wins (1 in-flight + at most 1 queued). */
export function createBrowserScreencastReemulateScheduler(deps: {
  enqueue: (work: () => Promise<void>) => Promise<void>
  isInactive: () => boolean
  invalidateDeviceMetrics: () => void
  applyDeviceMetrics: () => Promise<void>
  getActiveLanes: () => BrowserScreencastLaneController[]
}): BrowserScreencastReemulateScheduler {
  let queuedReemulate: Promise<void> | null = null
  let resizeCaptureAbort = new AbortController()
  let epoch = 0
  const resetResizeCaptureAbort = (): void => {
    if (resizeCaptureAbort.signal.aborted) {
      resizeCaptureAbort = new AbortController()
    }
  }
  const reemulate = (): Promise<void> => {
    epoch += 1
    // Keep captures aborted until this resize applies metrics so snapshots queued ahead of it drain immediately.
    resizeCaptureAbort.abort()
    if (queuedReemulate) {
      return queuedReemulate
    }
    let resolveMetrics!: () => void
    let rejectMetrics!: (error: unknown) => void
    const metricsApplied = new Promise<void>((resolve, reject) => {
      resolveMetrics = resolve
      rejectMetrics = reject
    })
    // Avoid unhandled rejection when fire-and-forget callers (e.g. guest view clamp) trigger reemulate.
    metricsApplied.catch(() => {})
    queuedReemulate = metricsApplied
    void deps.enqueue(async () => {
      let settled = false
      const runEpoch = epoch
      try {
        if (queuedReemulate === metricsApplied) {
          queuedReemulate = null
        }
        if (deps.isInactive()) {
          settled = true
          resolveMetrics()
          return
        }
        // Viewer-initiated viewport updates always re-assert metrics in case another writer changed them.
        deps.invalidateDeviceMetrics()
        // Apply metrics outside snapshot capture's catch so CDP failures propagate to the caller.
        await deps.applyDeviceMetrics()
        // Confirm once metrics land; a slow fallback snapshot capture must not delay confirmation into a stream reopen.
        settled = true
        resolveMetrics()
        if (deps.isInactive() || runEpoch !== epoch) {
          return
        }
        // Rearm snapshot captures only once no newer resize is pending.
        resetResizeCaptureAbort()
        const [first, ...rest] = deps.getActiveLanes()
        if (!first) {
          return
        }
        await first.reemulate()
        if (deps.isInactive() || runEpoch !== epoch) {
          return
        }
        for (const lane of rest) {
          void lane.reemulate().catch(() => {})
        }
      } catch (error) {
        if (!settled) {
          settled = true
          rejectMetrics(error)
        }
      } finally {
        if (runEpoch === epoch) {
          resetResizeCaptureAbort()
        }
        if (!settled) {
          resolveMetrics()
        }
      }
    })
    return metricsApplied
  }
  return {
    reemulate,
    getResizeAbortSignal: () => resizeCaptureAbort.signal
  }
}

export type BrowserScreencastEmulatedViewport = {
  /** A viewer asked for this viewport; the guest view limit may shrink what is emulated. */
  request: (viewport: BrowserScreencastViewport) => void
  /** Last viewport actually applied to the page; lanes use this so unapplied resizes never relabel frames. */
  getAppliedViewport: () => BrowserScreencastViewport
  applyDeviceMetricsOverride: () => Promise<void>
  /** True when `viewport` matches the live applied metrics at the current guest device-metrics epoch. */
  isApplied: (viewport: BrowserScreencastViewport) => boolean
  /** True while guest frames must be dropped pending re-emulation. */
  observeGuestViewSize: (metadata: BrowserScreencastFrameMetadata) => boolean
}

function viewportsEqual(a: BrowserScreencastViewport, b: BrowserScreencastViewport): boolean {
  return (
    a.viewportWidth === b.viewportWidth &&
    a.viewportHeight === b.viewportHeight &&
    a.deviceScaleFactor === b.deviceScaleFactor &&
    a.mobile === b.mobile
  )
}

/** The page's one emulated viewport, which every lane of its stream shows. */
export function createBrowserScreencastEmulatedViewport(deps: {
  webContents: WebContents
  options: BrowserScreencastOptions
  deviceMetrics: BrowserScreencastDeviceMetrics
  onViewport: (viewport: BrowserScreencastViewport) => void
  reemulate: () => Promise<void>
}): BrowserScreencastEmulatedViewport {
  const { options, deviceMetrics } = deps
  // Preserve the client request so the viewport can grow back after the guest view limit shrinks it.
  const embedderSizedGuest = isEmbedderSizedScreencastGuest(deps.webContents)
  const initialViewport: BrowserScreencastViewport = {
    viewportWidth: options.viewportWidth,
    viewportHeight: options.viewportHeight,
    deviceScaleFactor: options.deviceScaleFactor,
    mobile: options.mobile
  }
  let requestedViewport: BrowserScreencastViewport = { ...initialViewport }
  let appliedViewport: BrowserScreencastViewport = { ...initialViewport }
  let guestViewSize: BrowserScreencastGuestViewSize | null = null
  let requestVersion = 0
  let emulationGeneration = 0
  let appliedEmulationGeneration = 0
  const applyEffectiveViewport = (): boolean => {
    const next = clampScreencastViewportToGuestView(requestedViewport, guestViewSize)
    const changed =
      next.viewportWidth !== options.viewportWidth || next.viewportHeight !== options.viewportHeight
    Object.assign(options, next)
    if (changed) {
      emulationGeneration += 1
    }
    return changed
  }

  return {
    request: (viewport) => {
      requestVersion += 1
      requestedViewport = { ...viewport }
      applyEffectiveViewport()
    },
    getAppliedViewport: () => ({ ...appliedViewport }),
    applyDeviceMetricsOverride: async () => {
      const version = requestVersion
      const generation = emulationGeneration
      const target: BrowserScreencastViewport = {
        viewportWidth: options.viewportWidth,
        viewportHeight: options.viewportHeight,
        deviceScaleFactor: options.deviceScaleFactor,
        mobile: options.mobile
      }
      try {
        await deviceMetrics.apply()
        if (!viewportsEqual(appliedViewport, target)) {
          appliedViewport = target
          deps.onViewport(target)
        }
      } catch (error) {
        // Roll back rejected metrics unless a newer request superseded this attempt, so later snapshots cannot apply it silently.
        if (version === requestVersion) {
          requestedViewport = { ...appliedViewport }
          Object.assign(options, appliedViewport)
        }
        throw error
      } finally {
        // Advance even on failure so a rejected metrics write cannot suppress live frames forever.
        appliedEmulationGeneration = Math.max(appliedEmulationGeneration, generation)
      }
    },
    isApplied: (candidate) =>
      deviceMetrics.isApplied(clampScreencastViewportToGuestView(candidate, guestViewSize)),
    observeGuestViewSize: (metadata) => {
      if (!embedderSizedGuest) {
        return false
      }
      const size = readScreencastGuestViewSize(metadata)
      if (size && (guestViewSize?.width !== size.width || guestViewSize.height !== size.height)) {
        guestViewSize = size
        if (applyEffectiveViewport()) {
          requestVersion += 1
          void deps.reemulate().catch(() => {})
        }
      }
      // Reject old-layout crops until queued viewport metrics have landed.
      return appliedEmulationGeneration < emulationGeneration
    }
  }
}
