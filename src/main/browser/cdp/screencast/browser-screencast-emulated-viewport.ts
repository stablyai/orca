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

/** Coalesces viewport re-emulation bursts to latest-wins (1 in-flight + at most 1 queued). */
export function createBrowserScreencastReemulateScheduler(deps: {
  enqueue: (work: () => Promise<void>) => Promise<void>
  isInactive: () => boolean
  invalidateDeviceMetrics: () => void
  applyDeviceMetrics: () => Promise<void>
  getActiveLanes: () => BrowserScreencastLaneController[]
}): () => Promise<void> {
  let queuedReemulate: Promise<void> | null = null
  let epoch = 0
  return (): Promise<void> => {
    epoch += 1
    if (queuedReemulate) {
      return queuedReemulate
    }
    const queued = deps.enqueue(async () => {
      if (queuedReemulate === queued) {
        queuedReemulate = null
      }
      if (deps.isInactive()) {
        return
      }
      const runEpoch = epoch
      // Viewer-initiated viewport updates always re-assert metrics in case another writer changed them.
      deps.invalidateDeviceMetrics()
      // Apply metrics outside snapshot capture's catch so CDP failures propagate to the caller.
      await deps.applyDeviceMetrics()
      if (deps.isInactive() || runEpoch !== epoch) {
        return
      }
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
    })
    queuedReemulate = queued
    return queued
  }
}

export type BrowserScreencastEmulatedViewport = {
  /** A viewer asked for this viewport; the guest view limit may shrink what is emulated. */
  request: (viewport: BrowserScreencastViewport) => void
  applyDeviceMetricsOverride: () => Promise<void>
  /** True while guest frames must be dropped pending re-emulation. */
  observeGuestViewSize: (metadata: BrowserScreencastFrameMetadata) => boolean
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
  let requestedViewport: BrowserScreencastViewport = {
    viewportWidth: options.viewportWidth,
    viewportHeight: options.viewportHeight,
    deviceScaleFactor: options.deviceScaleFactor,
    mobile: options.mobile
  }
  let guestViewSize: BrowserScreencastGuestViewSize | null = null
  let emulationGeneration = 0
  let appliedEmulationGeneration = 0
  const applyEffectiveViewport = (): boolean => {
    const next = clampScreencastViewportToGuestView(requestedViewport, guestViewSize)
    const changed =
      next.viewportWidth !== options.viewportWidth || next.viewportHeight !== options.viewportHeight
    Object.assign(options, next)
    deps.onViewport(next)
    if (changed) {
      emulationGeneration += 1
    }
    return changed
  }

  return {
    request: (viewport) => {
      requestedViewport = { ...viewport }
      applyEffectiveViewport()
    },
    applyDeviceMetricsOverride: () => {
      const generation = emulationGeneration
      const applied = deviceMetrics.apply()
      // Advance even on failure so a rejected metrics write cannot suppress live frames forever.
      const markApplied = (): void => {
        appliedEmulationGeneration = Math.max(appliedEmulationGeneration, generation)
      }
      applied.then(markApplied, markApplied)
      return applied
    },
    observeGuestViewSize: (metadata) => {
      if (!embedderSizedGuest) {
        return false
      }
      const size = readScreencastGuestViewSize(metadata)
      if (size && (guestViewSize?.width !== size.width || guestViewSize.height !== size.height)) {
        guestViewSize = size
        if (applyEffectiveViewport()) {
          void deps.reemulate().catch(() => {})
        }
      }
      // Reject old-layout crops until queued viewport metrics have landed.
      return appliedEmulationGeneration < emulationGeneration
    }
  }
}
