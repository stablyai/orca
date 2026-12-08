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
import {
  MAX_REEMULATE_APPLY_ATTEMPTS,
  VIEWPORT_APPLY_BUDGET_MS,
  type BrowserScreencastReemulateSource
} from './browser-screencast-reemulate-scheduler'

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
  /** Rolls back an unconfirmed requested viewport (e.g. queue budget timeout) so later snapshots cannot apply it silently. */
  rollbackPendingRequest: () => void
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
  reemulate: (source?: BrowserScreencastReemulateSource) => Promise<void>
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

  const restoreRollbackViewport = (): void => {
    requestedViewport = { ...rollbackViewport }
    // Keep the observed guest-view limit so a timed-out clamp or resize never widens options past the embedder.
    Object.assign(options, clampScreencastViewportToGuestView(rollbackViewport, guestViewSize))
  }

  const rollbackPendingRequest = (): void => {
    requestVersion += 1
    restoreRollbackViewport()
    appliedEmulationGeneration = Math.max(appliedEmulationGeneration, emulationGeneration)
  }

  const applyDeviceMetricsOverride = async (
    opts?: BrowserScreencastApplyMetricsOptions
  ): Promise<boolean> => {
    if (opts?.isCancelled?.()) {
      return false
    }
    const version = requestVersion
    const generation = emulationGeneration
    const maxAttempts = opts?.maxAttempts ?? 1
    const deadlineAt = opts?.deadlineAt ?? Date.now() + VIEWPORT_APPLY_BUDGET_MS
    try {
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (opts?.isCancelled?.() || version !== requestVersion) {
          return false
        }
        if (Date.now() >= deadlineAt) {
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
          if (opts?.isCancelled?.() || version !== requestVersion) {
            return false
          }
          rollbackViewport = target
          if (!viewportsEqual(appliedViewport, target)) {
            appliedViewport = target
            deps.onViewport(target)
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
        restoreRollbackViewport()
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
    rollbackPendingRequest,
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
          void deps.reemulate('clamp').catch(() => {})
        }
      }
      // Reject old-layout crops until queued viewport metrics have landed.
      return appliedEmulationGeneration < emulationGeneration
    }
  }
}
