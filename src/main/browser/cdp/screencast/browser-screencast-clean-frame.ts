import type { BrowserScreencastLaneController } from './browser-screencast-lane'
import type { BrowserScreencastCleanFrameOptions } from './browser-screencast-stream-types'

// Fits inside the 5s remote clean-frame deadline so failures return an explicit negative ack instead of timing out the viewer.
export const CLEAN_FRAME_CAPTURE_BUDGET_MS = 4_000

export type CleanMarkDeadline = {
  signal?: AbortSignal
  deadlineAt?: number
}

export function isCleanMarkExpired(options?: CleanMarkDeadline): boolean {
  return (
    options?.signal?.aborted === true ||
    (options?.deadlineAt !== undefined && Date.now() >= options.deadlineAt)
  )
}

export function createCleanMarkWaiters(
  isInactive: () => boolean,
  getLastEmittedCleanMark: () => number | undefined
) {
  type Waiter = { mark: number; settle: (emitted: boolean) => void }
  const waiters = new Set<Waiter>()
  return {
    notify(emittedMark: number | undefined): void {
      if (emittedMark === undefined || waiters.size === 0) {
        return
      }
      for (const waiter of Array.from(waiters)) {
        if (emittedMark >= waiter.mark) {
          waiter.settle(true)
        }
      }
    },
    failAll(): void {
      for (const waiter of Array.from(waiters)) {
        waiter.settle(false)
      }
    },
    wait(mark: number, signal?: AbortSignal): Promise<boolean> {
      const lastMark = getLastEmittedCleanMark()
      if (lastMark !== undefined && lastMark >= mark) {
        return Promise.resolve(true)
      }
      if (isInactive() || signal?.aborted) {
        return Promise.resolve(false)
      }
      return new Promise<boolean>((resolve) => {
        const waiter: Waiter = {
          mark,
          settle: (emitted) => {
            waiters.delete(waiter)
            signal?.removeEventListener('abort', onAbort)
            resolve(emitted)
          }
        }
        const onAbort = (): void => waiter.settle(false)
        waiters.add(waiter)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
  }
}

export function createDeferredCleanMarkTracker(isInactive: () => boolean) {
  let deferred: ({ mark: number } & CleanMarkDeadline) | undefined
  const read = (): number | undefined => {
    if (!deferred) {
      return undefined
    }
    if (isCleanMarkExpired(deferred)) {
      deferred = undefined
      return undefined
    }
    return deferred.mark
  }
  return {
    defer(mark: number | undefined, options?: CleanMarkDeadline): boolean {
      if (mark === undefined || isInactive() || isCleanMarkExpired(options)) {
        return false
      }
      const existing = read()
      if (existing === undefined || mark >= existing) {
        deferred = { mark, signal: options?.signal, deadlineAt: options?.deadlineAt }
      }
      return true
    },
    resolveEffective(mark: number | undefined): number | undefined {
      const active = read()
      return mark !== undefined && active !== undefined ? Math.max(mark, active) : (mark ?? active)
    },
    clearIfCovered(emittedMark: number | undefined): void {
      if (deferred !== undefined && emittedMark !== undefined && emittedMark >= deferred.mark) {
        deferred = undefined
      }
    }
  }
}

export async function emitCleanFrameAcrossLanes(
  lanes: ReadonlySet<BrowserScreencastLaneController>,
  isInactive: () => boolean,
  stopSignal: AbortSignal,
  cleanMark: number,
  options?: BrowserScreencastCleanFrameOptions
): Promise<boolean> {
  const signal = options?.signal
  if (isInactive() || signal?.aborted) {
    return false
  }
  const activeLanes = Array.from(lanes).filter((lane) => !lane.isStopped())
  if (activeLanes.length === 0) {
    return false
  }
  const timeoutMs = options?.timeoutMs
  const deadlineAt = timeoutMs !== undefined ? Date.now() + timeoutMs : undefined
  const cleanAbort = new AbortController()
  const onOuterAbort = (): void => cleanAbort.abort()
  signal?.addEventListener('abort', onOuterAbort, { once: true })
  stopSignal.addEventListener('abort', onOuterAbort, { once: true })
  let resolveAborted!: () => void
  const aborted = new Promise<false>((resolve) => {
    resolveAborted = () => resolve(false)
  })
  cleanAbort.signal.addEventListener('abort', resolveAborted, { once: true })
  const budgetTimer =
    timeoutMs !== undefined ? setTimeout(() => cleanAbort.abort(), timeoutMs) : null
  try {
    const cleanOptions = { signal: cleanAbort.signal, deadlineAt }
    const allLanes = Promise.all(
      activeLanes.map(async (lane) => {
        const emitted = await lane.emitCleanFrame(cleanMark, cleanOptions).catch(() => false)
        if (!emitted && !lane.isStopped()) {
          cleanAbort.abort()
        }
        return { lane, emitted }
      })
    ).then((results) => {
      if (cleanAbort.signal.aborted || isInactive()) {
        return false
      }
      // Lanes stopped mid-capture no longer have viewers; every remaining active lane must emit.
      const remaining = results.filter(({ lane }) => !lane.isStopped())
      return remaining.length > 0 && remaining.every(({ emitted }) => emitted)
    })
    return await Promise.race([allLanes, aborted])
  } finally {
    if (budgetTimer !== null) {
      clearTimeout(budgetTimer)
    }
    signal?.removeEventListener('abort', onOuterAbort)
    stopSignal.removeEventListener('abort', onOuterAbort)
    cleanAbort.signal.removeEventListener('abort', resolveAborted)
  }
}
