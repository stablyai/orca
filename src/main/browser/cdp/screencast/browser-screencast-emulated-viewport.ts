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

const MAX_REEMULATE_APPLY_ATTEMPTS = 3
// Fits offscreen capture settle pre-wait + bounded viewport-apply retries inside the 10s viewer confirm timeout.
const VIEWPORT_APPLY_BUDGET_MS = 8_000

export type BrowserScreencastReemulateScheduler = {
  reemulate: () => Promise<void>
  getResizeAbortSignal: () => AbortSignal
}

/** Coalesces viewport re-emulation bursts to latest-wins (1 in-flight + at most 1 queued). */
export function createBrowserScreencastReemulateScheduler(deps: {
  enqueue: (work: () => Promise<void>) => Promise<void>
  isInactive: () => boolean
  invalidateDeviceMetrics: () => void
  applyDeviceMetrics: (opts: {
    maxAttempts: number
    deadlineAt: number
    isCancelled: () => boolean
    invalidate: () => void
    throwIfUnconfirmed: boolean
  }) => Promise<boolean>
  getActiveLanes: () => BrowserScreencastLaneController[]
}): BrowserScreencastReemulateScheduler {
  let queuedReemulate: Promise<void> | null = null
  let queuedDeadlineAt = 0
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
    queuedDeadlineAt = Date.now() + VIEWPORT_APPLY_BUDGET_MS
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
      const runDeadlineAt = queuedDeadlineAt
      try {
        if (queuedReemulate === metricsApplied) {
          queuedReemulate = null
        }
        if (deps.isInactive()) {
          settled = true
          resolveMetrics()
          return
        }
        // Apply metrics outside snapshot capture's catch so CDP and unconfirmed-apply failures propagate to the caller.
        const applied = await deps.applyDeviceMetrics({
          maxAttempts: MAX_REEMULATE_APPLY_ATTEMPTS,
          deadlineAt: runDeadlineAt,
          isCancelled: () => deps.isInactive() || runEpoch !== epoch,
          invalidate: deps.invalidateDeviceMetrics,
          throwIfUnconfirmed: true
        })
        if (!applied) {
          if (!deps.isInactive() && runEpoch !== epoch && queuedReemulate) {
            // A superseding epoch (e.g. guest view clamp) cancelled this attempt; settle from its outcome instead of confirming early.
            settled = true
            queuedReemulate.then(resolveMetrics, rejectMetrics)
            return
          }
          settled = true
          resolveMetrics()
          return
        }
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
        if (!deps.isInactive() && runEpoch === epoch) {
          // Options rolled back after a failed or unconfirmed write; re-assert via recovery capture.
          for (const lane of deps.getActiveLanes()) {
            lane.scheduleNavigationFrameCapture()
          }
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

export type BrowserScreencastApplyMetricsOptions = {
  maxAttempts?: number
  deadlineAt?: number
  isCancelled?: () => boolean
  invalidate?: () => void
  throwIfUnconfirmed?: boolean
}

export type BrowserScreencastEmulatedViewport = {
  /** A viewer asked for this viewport; the guest view limit may shrink what is emulated. */
  request: (viewport: BrowserScreencastViewport) => void
  /** Last viewport actually applied to the page; lanes use this so unapplied resizes never relabel frames. */
  getAppliedViewport: () => BrowserScreencastViewport
  applyDeviceMetricsOverride: (opts?: BrowserScreencastApplyMetricsOptions) => Promise<boolean>
  applyInitialDeviceMetrics: (isCancelled: () => boolean) => Promise<boolean>
  /** True when `viewport` matches the live applied metrics at the current guest device-metrics epoch. */
  isApplied: (viewport: BrowserScreencastViewport) => boolean
  /** True while guest frames must be dropped pending re-emulation. */
  observeGuestViewSize: (metadata: BrowserScreencastFrameMetadata) => boolean
}

const UNAPPLIED_VIEWPORT: BrowserScreencastViewport = {
  viewportWidth: undefined,
  viewportHeight: undefined,
  deviceScaleFactor: undefined,
  mobile: false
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
  let appliedViewport: BrowserScreencastViewport = { ...UNAPPLIED_VIEWPORT }
  // Seed rollback from initialViewport until the first confirmed apply so a rejected resize never clears initial metrics.
  let rollbackViewport: BrowserScreencastViewport = { ...initialViewport }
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

  const applyDeviceMetricsOverride = async (
    opts?: BrowserScreencastApplyMetricsOptions
  ): Promise<boolean> => {
    const version = requestVersion
    const generation = emulationGeneration
    const maxAttempts = opts?.maxAttempts ?? 1
    const deadlineAt = opts?.deadlineAt ?? Date.now() + VIEWPORT_APPLY_BUDGET_MS
    try {
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (opts?.isCancelled?.() || version !== requestVersion) {
          return false
        }
        if (attempt > 0 && Date.now() >= deadlineAt) {
          break
        }
        opts?.invalidate?.()
        const target: BrowserScreencastViewport = {
          viewportWidth: options.viewportWidth,
          viewportHeight: options.viewportHeight,
          deviceScaleFactor: options.deviceScaleFactor,
          mobile: options.mobile
        }
        const applied = await deviceMetrics.apply({
          deadlineAt,
          isCancelled: () => opts?.isCancelled?.() === true || version !== requestVersion
        })
        if (applied) {
          rollbackViewport = target
          if (!viewportsEqual(appliedViewport, target)) {
            appliedViewport = target
            deps.onViewport(target)
          }
          if (opts?.isCancelled?.() || version !== requestVersion) {
            return false
          }
          return true
        }
      }
      if (opts?.throwIfUnconfirmed && !opts.isCancelled?.() && version === requestVersion) {
        throw new Error(
          Date.now() >= deadlineAt
            ? 'Timed out while confirming viewport update.'
            : 'Viewport update could not be confirmed due to a concurrent viewport change.'
        )
      }
      return false
    } catch (error) {
      // Roll back rejected metrics unless a newer request superseded this attempt, so later snapshots cannot apply it silently.
      if (version === requestVersion) {
        requestedViewport = { ...rollbackViewport }
        Object.assign(options, rollbackViewport)
      }
      throw error
    } finally {
      // Advance even on failure so a rejected metrics write cannot suppress live frames forever.
      appliedEmulationGeneration = Math.max(appliedEmulationGeneration, generation)
    }
  }

  return {
    request: (viewport) => {
      requestVersion += 1
      requestedViewport = { ...viewport }
      applyEffectiveViewport()
    },
    getAppliedViewport: () => ({ ...appliedViewport }),
    applyDeviceMetricsOverride,
    applyInitialDeviceMetrics: (isCancelled) =>
      applyDeviceMetricsOverride({
        maxAttempts: MAX_REEMULATE_APPLY_ATTEMPTS,
        deadlineAt: Date.now() + VIEWPORT_APPLY_BUDGET_MS,
        isCancelled,
        throwIfUnconfirmed: true
      }),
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
