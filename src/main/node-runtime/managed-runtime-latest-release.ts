import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import type { ManagedRuntime, ManagedRuntimePin } from './managed-runtime-release'

const REFRESH_MS = 60 * 60_000
// Callers join one lookup, so it has its own deadline: no caller's signal may end it for the rest.
const LOOKUP_DEADLINE_MS = 60_000

export type HourlyLookup<T> = {
  /** The last value a lookup answered, or undefined before one has. */
  latest: () => T | undefined
  latestWithFreshness: () => { value: T | undefined; fresh: boolean }
  /** Look up again when the last answer is over an hour old, joining one in flight; `signal` ends only this wait. */
  refresh: (signal?: AbortSignal) => Promise<void>
  /** Marks the cached answer stale so the next refresh looks up again, keeping the last value until it answers. */
  invalidate: () => void
}

/** A failed lookup keeps the last known value and is retried on the next refresh. */
export function hourlyLookup<T>(
  fetchLatest: (signal?: AbortSignal) => Promise<T>
): HourlyLookup<T> {
  let latest: { value: T; at: number; invalidated?: boolean } | null = null
  let lookup: Promise<void> | null = null
  let generation = 0
  let lookupGeneration = 0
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
    invalidate: () => {
      generation += 1
      if (latest) {
        latest.invalidated = true
      }
    },
    refresh: async (signal) => {
      const targetGeneration = generation
      if (isFresh()) {
        return
      }
      if (!lookup) {
        signal?.throwIfAborted()
        lookupGeneration = generation
        lookup = lookUp()
      }
      const joinedGeneration = lookupGeneration
      await waitForPromiseWithSignal(lookup, signal)
      if (joinedGeneration < targetGeneration) {
        return api.refresh(signal)
      }
    }
  }
  return api

  function lookUp(): Promise<void> {
    const deadline = AbortSignal.timeout(LOOKUP_DEADLINE_MS)
    const startedGeneration = generation
    return fetchLatest(deadline)
      .then(
        (value) => {
          latest = {
            value,
            at: Date.now(),
            ...(startedGeneration !== generation ? { invalidated: true } : {})
          }
        },
        (error: unknown) => {
          if (latest) {
            latest.invalidated = true
          }
          // Install surfaces show this text, so say what stalled instead of a bare timeout.
          throw deadline.aborted
            ? new Error('Looking up the latest release took longer than a minute. Try again.', {
                cause: error
              })
            : error
        }
      )
      .finally(() => {
        lookup = null
      })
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
