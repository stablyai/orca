import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { WebContents } from 'electron'
import type { BrowserScreencastFrameMetadata } from '#shared/browser/screencast/browser-screencast-protocol'
import type { BrowserScreencastDeviceMetrics } from './browser-screencast-device-metrics'
import {
  clampScreencastViewportToGuestView,
  viewportsEqual,
  isEmbedderSizedScreencastGuest,
  readScreencastGuestViewSize,
  screencastHostViewportScale,
  screencastHostViewportSize,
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
  /** Releases any embedder webview box size override held by this stream. */
  releaseHostViewport: () => Promise<void> | void
}

const UNAPPLIED_VIEWPORT: BrowserScreencastViewport = {
  viewportWidth: undefined,
  viewportHeight: undefined,
  deviceScaleFactor: undefined,
  mobile: false
}

// Bound teardown preset restoration so a wedged guest CDP call can never hang session.done.
const SCREENCAST_HOST_RELEASE_TIMEOUT_MS = 2_000

type HostSize = BrowserScreencastGuestViewSize | null
function sameHostViewportSize(a: HostSize | undefined, b: HostSize): boolean {
  return a !== undefined && a?.width === b?.width && a?.height === b?.height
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
  const hostScale = (): number => options.readHostDeviceScaleFactor?.() ?? 1
  let appliedHostViewportScale = screencastHostViewportScale(options, hostScale())
  const hostViewportSizeFor = (
    viewport: BrowserScreencastViewport
  ): BrowserScreencastGuestViewSize | null => screencastHostViewportSize(viewport, hostScale())
  // Preserve the client request so the viewport can grow back after the guest view limit shrinks it.
  const embedderSizedGuest = isEmbedderSizedScreencastGuest(deps.webContents)
  const initialViewport: BrowserScreencastViewport = {
    viewportWidth: options.viewportWidth,
    viewportHeight: options.viewportHeight,
    deviceScaleFactor: options.deviceScaleFactor,
    mobile: options.mobile,
    fitMobileViewport: options.fitMobileViewport
  }
  let requestedViewport: BrowserScreencastViewport = { ...initialViewport }
  let appliedViewport: BrowserScreencastViewport = { ...UNAPPLIED_VIEWPORT }
  // Seed rollback from initialViewport until the first confirmed apply so a rejected resize never clears initial metrics.
  let rollbackViewport: BrowserScreencastViewport = { ...initialViewport }
  let guestViewSize: BrowserScreencastGuestViewSize | null = null
  // Undefined means delivery failed, including a failed clear of the previous size.
  let lastHostViewportSize: HostSize | undefined = null
  let failedHostViewportSize: { width: number; height: number } | null = null
  let resizingHostViewportCount = 0
  let pendingHostRollback = false
  let interrupted = false
  let hostViewportTouched = false
  let released = false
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

  const needsRestore = (): boolean =>
    interrupted || appliedViewport.viewportWidth !== undefined || deviceMetrics.isOverridden()
  const needsClear = () => lastHostViewportSize !== null || needsRestore()
  const syncReleasedOrRolledBackHostViewport = async (nextSize: HostSize): Promise<void> => {
    if (!embedderSizedGuest || !options.setHostViewport) {
      return
    }
    const clearHost = nextSize === null && hostViewportTouched
    if (!clearHost && sameHostViewportSize(lastHostViewportSize, nextSize)) {
      return
    }
    const handoff = clearHost && !!lastHostViewportSize
    lastHostViewportSize = nextSize
    failedHostViewportSize = null
    guestViewSize = null
    const restorePreset = clearHost && needsRestore()
    const version = requestVersion
    interrupted ||= restorePreset
    let delivered = false
    try {
      delivered = (await options.setHostViewport(nextSize, { restorePreset })) !== false
    } catch {
      delivered = false
    }
    if (!delivered && lastHostViewportSize === nextSize) {
      lastHostViewportSize = undefined
      if (handoff && interrupted && !released && version === requestVersion) {
        return syncReleasedOrRolledBackHostViewport(null)
      }
    } else if (delivered && restorePreset && version === requestVersion) {
      interrupted = false
    }
  }

  const restoreRollbackViewport = (): void => {
    requestedViewport = { ...rollbackViewport }
    if (!released) {
      pendingHostRollback = resizingHostViewportCount > 0
      if (!pendingHostRollback) {
        syncReleasedOrRolledBackHostViewport(hostViewportSizeFor(rollbackViewport))
      }
    }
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
    if (released || opts?.isCancelled?.()) {
      return false
    }
    const version = requestVersion
    let generation = emulationGeneration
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
        const nextHostSize = hostViewportSizeFor(requestedViewport)
        if (
          !released &&
          embedderSizedGuest &&
          options.setHostViewport &&
          nextHostSize !== null &&
          !sameHostViewportSize(lastHostViewportSize, nextHostSize) &&
          !sameHostViewportSize(failedHostViewportSize, nextHostSize)
        ) {
          hostViewportTouched = true
          resizingHostViewportCount += 1
          let delivered = false
          try {
            delivered = (await options.setHostViewport(nextHostSize, { deadlineAt })) !== false
          } catch {
            delivered = false
          } finally {
            resizingHostViewportCount -= 1
          }
          if (released) {
            return false
          }
          if (!delivered) {
            // Leave existing guestViewSize clamp intact and don't retry this size in a frame-clamp loop.
            failedHostViewportSize = nextHostSize
          } else {
            failedHostViewportSize = null
            lastHostViewportSize = nextHostSize
            if (pendingHostRollback) {
              pendingHostRollback = false
              syncReleasedOrRolledBackHostViewport(hostViewportSizeFor(rollbackViewport))
              return false
            }
            // Drop stale pre-resize clamps whenever the host box actually grew, including superseded same-size DPR updates.
            guestViewSize = null
            applyEffectiveViewport()
            if (version !== requestVersion || opts?.isCancelled?.()) {
              // Queued superseding apply sees lastHostViewportSize = nextHostSize and awaits its own resize/clear.
              return false
            }
            generation = emulationGeneration
          }
        }
        const target: BrowserScreencastViewport = {
          viewportWidth: options.viewportWidth,
          viewportHeight: options.viewportHeight,
          deviceScaleFactor: options.deviceScaleFactor,
          mobile: options.mobile,
          fitMobileViewport: options.fitMobileViewport
        }
        const clearHost = nextHostSize === null && hostViewportTouched && needsClear()
        const applied = await deviceMetrics.apply({
          deadlineAt,
          isCancelled: () => opts?.isCancelled?.() === true || version !== requestVersion
        })
        interrupted ||= deviceMetrics.isOverridden()
        if (applied) {
          if (opts?.isCancelled?.() || version !== requestVersion) {
            return false
          }
          if (clearHost) {
            syncReleasedOrRolledBackHostViewport(null)
          }
          pendingHostRollback = false
          rollbackViewport = target
          appliedHostViewportScale = deviceMetrics.hostViewportScale()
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
      interrupted ||= deviceMetrics.isOverridden()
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
      pendingHostRollback = false
      requestedViewport = { fitMobileViewport: undefined, ...viewport }
      if (!sameHostViewportSize(failedHostViewportSize, hostViewportSizeFor(viewport))) {
        failedHostViewportSize = null
      }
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
      if (resizingHostViewportCount > 0) {
        return true
      }
      const size = readScreencastGuestViewSize(metadata, appliedHostViewportScale, appliedViewport)
      if (size && (guestViewSize?.width !== size.width || guestViewSize.height !== size.height)) {
        guestViewSize = size
        if (applyEffectiveViewport()) {
          requestVersion += 1
          void deps.reemulate('clamp').catch(() => {})
        }
      }
      // Reject old-layout crops until queued viewport metrics have landed.
      return appliedEmulationGeneration < emulationGeneration
    },
    releaseHostViewport: () => {
      released = true
      requestVersion += 1
      pendingHostRollback = false
      failedHostViewportSize = null
      if (lastHostViewportSize !== null || hostViewportTouched) {
        const pending = syncReleasedOrRolledBackHostViewport(null)
        return withTimeout(pending, SCREENCAST_HOST_RELEASE_TIMEOUT_MS, undefined)
      }
      return undefined
    }
  }
}
