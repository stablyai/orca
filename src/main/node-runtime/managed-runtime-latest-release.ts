import { abortSignalReason, throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import { PromiseSettlementWaiters } from '#shared/concurrency/promise-settlement-waiters'
import type { ManagedRuntime, ManagedRuntimePin } from './managed-runtime-release'

const REFRESH_MS = 60 * 60_000
// Callers join one lookup, so it has its own deadline: no caller's signal may end it for the rest.
const LOOKUP_DEADLINE_MS = 60_000

export type HourlyLookup<T> = {
  /** The last value a lookup answered, or undefined before one has. */
  latest: () => T | undefined
  latestWithFreshness: () => { value: T | undefined; fresh: boolean }
  /** Look up again after an hour; cancel the shared lookup only when its last caller leaves. */
  refresh: (signal?: AbortSignal) => Promise<void>
  /** Marks the cached answer stale so the next refresh looks up again, keeping the last value until it answers. */
  invalidate: (unlessAskedWithinMs?: number) => boolean
}

/** A failed lookup keeps the last known value and is retried on the next refresh. */
export function hourlyLookup<T>(
  fetchLatest: (signal?: AbortSignal) => Promise<T>
): HourlyLookup<T> {
  let latest: { value: T; at: number; invalidated?: boolean } | null = null
  let lookup: {
    controller: AbortController
    waiters: PromiseSettlementWaiters<void>
    generation: number
  } | null = null
  let generation = 0
  let askedAt = 0
  const isFresh = () => {
    if (!latest || latest.invalidated) {
      return false
    }
    const age = Date.now() - latest.at
    return age >= 0 && age < REFRESH_MS
  }
  const api: HourlyLookup<T> = {
    latestWithFreshness: () => ({ value: latest?.value, fresh: isFresh() }),
    latest: () => latest?.value,
    invalidate: (unlessAskedWithinMs = 0) => {
      const age = Date.now() - askedAt
      if (age >= 0 && age < unlessAskedWithinMs) {
        return false
      }
      generation += 1
      if (latest) {
        latest.invalidated = true
      }
      return true
    },
    refresh: async (signal) => {
      throwIfSignalAborted(signal)
      const targetGeneration = generation
      if (isFresh()) {
        return
      }
      const current = (lookup ??= lookUp())
      await current.waiters.wait({
        signal,
        ...(signal && { createAbortError: () => abortSignalReason(signal) }),
        onAbandon: () => {
          if (lookup === current && current.waiters.waiterCount === 0) {
            lookup = null
            current.controller.abort()
          }
        }
      })
      if (current.generation < targetGeneration) {
        return api.refresh(signal)
      }
    }
  }
  return api

  function lookUp() {
    askedAt = Date.now()
    const controller = new AbortController()
    const deadline = AbortSignal.timeout(LOOKUP_DEADLINE_MS)
    const signal = AbortSignal.any([controller.signal, deadline])
    const startedGeneration = generation
    const promise = fetchLatest(signal)
      .then((value) => {
        throwIfSignalAborted(signal)
        latest = {
          value,
          at: Date.now(),
          ...(startedGeneration !== generation ? { invalidated: true } : {})
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && latest) {
          latest.invalidated = true
        }
        // Install surfaces show this text, so say what stalled instead of a bare timeout.
        throw deadline.aborted
          ? new Error('Looking up the latest release took longer than a minute. Try again.', {
              cause: error
            })
          : error
      })
    const waiters = new PromiseSettlementWaiters(promise, () => {
      if (lookup?.waiters === waiters) {
        lookup = null
      }
    })
    return { controller, waiters, generation: startedGeneration }
  }
}

/** Follow a published latest release, looked up at most hourly; a failed lookup keeps the last known release. */
export function followLatestRelease(
  fetchLatest: (signal?: AbortSignal) => Promise<ManagedRuntimePin | null>
): Required<Pick<ManagedRuntime, 'pin' | 'refreshPin' | 'invalidatePin' | 'pinWithFreshness'>> {
  const release = hourlyLookup(fetchLatest)
  return {
    pin: () => release.latest() ?? null,
    pinWithFreshness: () => {
      const { value, fresh } = release.latestWithFreshness()
      return { value: value ?? null, fresh: fresh && value != null }
    },
    refreshPin: release.refresh,
    invalidatePin: release.invalidate
  }
}
