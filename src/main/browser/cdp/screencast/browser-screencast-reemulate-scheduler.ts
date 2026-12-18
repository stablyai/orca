import type { BrowserScreencastLaneController } from './browser-screencast-lane'

export const MAX_REEMULATE_APPLY_ATTEMPTS = 3
// Fits offscreen capture settle pre-wait + bounded viewport-apply retries inside the 10s viewer confirm timeout.
export const VIEWPORT_APPLY_BUDGET_MS = 8_000

export type BrowserScreencastReemulateSource = 'viewer' | 'clamp'

export type BrowserScreencastReemulateScheduler = {
  reemulate: (source?: BrowserScreencastReemulateSource) => Promise<void>
  getResizeAbortSignal: () => AbortSignal
  dispose: () => void
}

type ActiveViewerRequest = {
  generation: number
  deadlineAt: number
  promise: Promise<void>
  expire: () => void
}

type QueuedReemulateBatch = {
  promise: Promise<void>
  deadlineAt: number
  expire: () => void
}

/** Coalesces viewport re-emulation bursts to latest-wins (1 in-flight + at most 1 queued). */
export function createBrowserScreencastReemulateScheduler(deps: {
  enqueue: (work: () => Promise<void>) => Promise<void>
  isInactive: () => boolean
  invalidateDeviceMetrics: () => void
  rollbackPendingViewport: () => void
  applyDeviceMetrics: (opts: {
    maxAttempts: number
    deadlineAt: number
    isCancelled: () => boolean
    invalidate: () => void
    throwIfUnconfirmed: boolean
  }) => Promise<boolean>
  getActiveLanes: () => BrowserScreencastLaneController[]
}): BrowserScreencastReemulateScheduler {
  let queuedBatch: QueuedReemulateBatch | null = null
  let resizeCaptureAbort = new AbortController()
  let epoch = 0
  let viewerGeneration = 0
  let activeViewerRequest: ActiveViewerRequest | null = null
  const activeBatchDisposers = new Set<() => void>()
  const resetResizeCaptureAbort = (): void => {
    if (resizeCaptureAbort.signal.aborted) {
      resizeCaptureAbort = new AbortController()
    }
  }
  const reemulate = (source: BrowserScreencastReemulateSource = 'viewer'): Promise<void> => {
    if (deps.isInactive()) {
      return Promise.resolve()
    }
    const now = Date.now()
    if (
      source === 'clamp' &&
      !queuedBatch &&
      activeViewerRequest?.generation === viewerGeneration &&
      activeViewerRequest.deadlineAt <= now
    ) {
      // Expire immediately so an in-flight apply finishing in the same poll phase cannot confirm an unapplied clamp.
      const expired = activeViewerRequest
      expired.expire()
      return expired.promise
    }
    if (source === 'viewer') {
      viewerGeneration += 1
    }
    epoch += 1
    // Keep captures aborted until this resize applies metrics so snapshots queued ahead of it drain immediately.
    resizeCaptureAbort.abort()
    if (queuedBatch) {
      if (source === 'viewer') {
        activeViewerRequest = {
          generation: viewerGeneration,
          deadlineAt: queuedBatch.deadlineAt,
          promise: queuedBatch.promise,
          expire: queuedBatch.expire
        }
      }
      return queuedBatch.promise
    }
    // Carry an unsettled viewer request's deadline across guest-view clamp retries so a clamp cannot outlive a rejected request.
    const inheritingViewerDeadline =
      source === 'clamp' && activeViewerRequest?.generation === viewerGeneration
    const batchDeadlineAt = inheritingViewerDeadline
      ? activeViewerRequest!.deadlineAt
      : now + VIEWPORT_APPLY_BUDGET_MS
    const budgetMs = Math.max(0, batchDeadlineAt - now)
    let resolveMetrics!: () => void
    let rejectMetrics!: (error: unknown) => void
    const metricsApplied = new Promise<void>((resolve, reject) => {
      resolveMetrics = resolve
      rejectMetrics = reject
    })
    // Avoid unhandled rejection when fire-and-forget callers (e.g. guest view clamp) trigger reemulate.
    metricsApplied.catch(() => {})
    let settled = false
    let timedOut = false
    let started = false
    let runEpoch = 0
    let chained = false
    let budgetTimer: ReturnType<typeof setTimeout> | null = null
    const cleanupTimer = (): void => {
      if (budgetTimer !== null) {
        clearTimeout(budgetTimer)
        budgetTimer = null
      }
      activeBatchDisposers.delete(disposeBatch)
      if (activeViewerRequest?.promise === metricsApplied) {
        activeViewerRequest = null
      }
    }
    const settleResolve = (): void => {
      if (settled) {
        return
      }
      settled = true
      cleanupTimer()
      resolveMetrics()
    }
    const settleReject = (error: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      cleanupTimer()
      rejectMetrics(error)
    }
    const disposeBatch = (): void => {
      if (queuedBatch?.promise === metricsApplied) {
        queuedBatch = null
      }
      settleResolve()
    }
    const expireBatch = (): void => {
      if (budgetTimer !== null) {
        clearTimeout(budgetTimer)
        budgetTimer = null
      }
      if (settled) {
        return
      }
      if (deps.isInactive()) {
        disposeBatch()
        return
      }
      timedOut = true
      const isCurrentEpoch = !started || runEpoch === epoch
      if (queuedBatch?.promise === metricsApplied) {
        queuedBatch = null
      }
      if (isCurrentEpoch) {
        deps.rollbackPendingViewport()
        deps.invalidateDeviceMetrics()
        resetResizeCaptureAbort()
      }
      settleReject(new Error('Timed out while confirming viewport update.'))
      if (isCurrentEpoch && !deps.isInactive()) {
        for (const lane of deps.getActiveLanes()) {
          lane.scheduleNavigationFrameCapture()
        }
      }
    }
    queuedBatch = {
      promise: metricsApplied,
      deadlineAt: batchDeadlineAt,
      expire: expireBatch
    }
    if (source === 'viewer') {
      activeViewerRequest = {
        generation: viewerGeneration,
        deadlineAt: batchDeadlineAt,
        promise: metricsApplied,
        expire: expireBatch
      }
    }
    activeBatchDisposers.add(disposeBatch)
    // Settle on a timer so serialized update/capture queues cannot hold confirmation past the 10s viewer timeout.
    budgetTimer = setTimeout(expireBatch, budgetMs)
    void deps.enqueue(async () => {
      if (queuedBatch?.promise === metricsApplied) {
        queuedBatch = null
      }
      if (settled || timedOut) {
        return
      }
      started = true
      runEpoch = epoch
      try {
        if (deps.isInactive()) {
          settleResolve()
          return
        }
        // Apply metrics outside snapshot capture's catch so CDP and unconfirmed-apply failures propagate to the caller.
        const applied = await deps.applyDeviceMetrics({
          maxAttempts: MAX_REEMULATE_APPLY_ATTEMPTS,
          deadlineAt: batchDeadlineAt,
          isCancelled: () => deps.isInactive() || timedOut || runEpoch !== epoch,
          invalidate: deps.invalidateDeviceMetrics,
          throwIfUnconfirmed: true
        })
        if (settled || timedOut) {
          return
        }
        if (!applied) {
          if (!deps.isInactive() && runEpoch !== epoch && queuedBatch) {
            // A superseding epoch (e.g. guest view clamp) cancelled this attempt; settle from its outcome instead of confirming early.
            chained = true
            queuedBatch.promise.then(settleResolve, settleReject)
            return
          }
          if (!deps.isInactive() && Date.now() >= batchDeadlineAt) {
            expireBatch()
            return
          }
          settleResolve()
          return
        }
        // Confirm once metrics land; a slow fallback snapshot capture must not delay confirmation into a stream reopen.
        settleResolve()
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
          settleReject(error)
        }
        if (!timedOut && !deps.isInactive() && runEpoch === epoch) {
          // Options rolled back after a failed or unconfirmed write; re-assert via recovery capture.
          for (const lane of deps.getActiveLanes()) {
            lane.scheduleNavigationFrameCapture()
          }
        }
      } finally {
        if (!timedOut && runEpoch === epoch) {
          resetResizeCaptureAbort()
        }
        if (!settled && !chained) {
          settleResolve()
        }
      }
    })
    return metricsApplied
  }
  const dispose = (): void => {
    for (const disposeBatch of Array.from(activeBatchDisposers)) {
      disposeBatch()
    }
    activeBatchDisposers.clear()
    activeViewerRequest = null
  }
  return {
    reemulate,
    getResizeAbortSignal: () => resizeCaptureAbort.signal,
    dispose
  }
}
