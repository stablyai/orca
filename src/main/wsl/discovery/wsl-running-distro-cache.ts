import { isIncompleteChildOutput } from '#shared/process-streams/bounded-child-output-drain'
import { wslDistroListRetryDelayMs } from './wsl-distro-retry'

// Preserve last-known-good state and back off failed discovery so sessions survive a persistent wsl.exe outage.
let cache: string[] | null = null
// Monotonic start of the probe that produced `cache`; it answers any caller anchored before then.
let cacheStartedAt = -Infinity
let cacheAnsweredAt = -Infinity
let retryAfterMs = 0
let failureStreak = 0
// One read per failure window may skip the backoff, so a single failed read cannot block gate reads for minutes.
let backoffBypassed = false
type RunningDistroObservation = { distros: string[]; confirmed: boolean }
let inFlightProbe: Promise<RunningDistroObservation> | null = null
// Monotonic start of the in-flight probe, and one probe chained after it for callers it predates.
let inFlightStartedAt = 0
let chainedProbe: Promise<RunningDistroObservation> | null = null
type RunningDistroStopListener = (stopped: string[], running: string[], observedAt?: number) => void
const stopListeners = new Set<RunningDistroStopListener>()

/** Notified when a confirmed probe no longer lists a distro the previous one did. */
export function onRunningWslDistrosStopped(listener: RunningDistroStopListener): () => void {
  stopListeners.add(listener)
  return () => stopListeners.delete(listener)
}

function notifyStopped(previous: string[] | null, running: string[], observedAt: number): void {
  if (!previous || stopListeners.size === 0) {
    return
  }
  const current = new Set(running.map((distro) => distro.toLowerCase()))
  const stopped = previous.filter((distro) => !current.has(distro.toLowerCase()))
  if (stopped.length === 0) {
    return
  }
  for (const listener of stopListeners) {
    try {
      listener(stopped, running, observedAt)
    } catch (error) {
      console.warn('[wsl] running-distro stop listener failed', error)
    }
  }
}

type ConfirmedObservationListener = (distros: readonly string[], probeStartedAt: number) => void

const confirmedObservationListeners = new Set<ConfirmedObservationListener>()

/** Notified with every confirmed (successful) probe result and when its probe started; never a fallback list. */
export function onConfirmedRunningWslDistros(listener: ConfirmedObservationListener): () => void {
  confirmedObservationListeners.add(listener)
  return () => {
    confirmedObservationListeners.delete(listener)
  }
}

function notifyConfirmedObservation(distros: readonly string[], probeStartedAt: number): void {
  for (const listener of confirmedObservationListeners) {
    try {
      listener(distros, probeStartedAt)
    } catch (error) {
      console.warn('[wsl] running-distro listener failed', error)
    }
  }
}

function armRetryAfterFailure(): void {
  const now = Date.now()
  // Concurrent completions belong to the retry window already armed by the first result.
  if (now < retryAfterMs) {
    return
  }
  failureStreak += 1
  retryAfterMs = now + wslDistroListRetryDelayMs(failureStreak)
  backoffBypassed = false
}

export type RunningWslDistroReadOptions = {
  requireConfirmed?: boolean
  /** performance.now(): only a probe started later may answer, e.g. after an exit. */
  startedAfter?: number
  /** Probe once even inside the failure backoff; later requests in the same window still wait. */
  bypassFailureBackoff?: boolean
}

/** Share probes; only failures use stale cache/backoff. A confirmed empty result means no running distros. */
export async function resolveRunningWslDistros(
  probe: (noteStart: (at: number) => void) => Promise<string[]>,
  options: RunningWslDistroReadOptions = {}
): Promise<string[]> {
  const observation = await observeRunningWslDistros(
    probe,
    options.startedAfter,
    options.bypassFailureBackoff
  )
  if (options.requireConfirmed && !observation.confirmed) {
    throw new Error('WSL running-distro discovery is unavailable. Retry when WSL is reachable.')
  }
  return observation.distros
}

function observeRunningWslDistros(
  probe: (noteStart: (at: number) => void) => Promise<string[]>,
  startedAfter?: number,
  bypassFailureBackoff = false
): Promise<RunningDistroObservation> {
  if (startedAfter !== undefined && cache && cacheStartedAt > startedAfter) {
    return Promise.resolve({ distros: cache, confirmed: true })
  }
  if (inFlightProbe && (startedAfter === undefined || inFlightStartedAt > startedAfter)) {
    return inFlightProbe
  }
  if (inFlightProbe) {
    // The in-flight probe predates what this caller must see: one fresh probe follows it, shared.
    chainedProbe ??= inFlightProbe.then(() => {
      chainedProbe = null
      return observeRunningWslDistros(probe)
    })
    return chainedProbe
  }
  if (Date.now() < retryAfterMs) {
    if (!bypassFailureBackoff || backoffBypassed) {
      return Promise.resolve({ distros: cache ?? [], confirmed: false })
    }
    backoffBypassed = true
  }
  let startedAt = performance.now()
  inFlightStartedAt = startedAt
  const runAttempt = () => {
    startedAt = performance.now()
    return probe((at) => {
      startedAt = Number.isFinite(at) ? at : startedAt
    })
  }
  const result = runAttempt()
    .catch((error: unknown) => {
      // wsl.exe answered and exited but its output was lost: ask once more before backing off.
      if (isIncompleteChildOutput(error)) {
        return runAttempt()
      }
      throw error
    })
    .then((distros) => {
      const previous = cache
      cache = distros
      cacheStartedAt = startedAt
      cacheAnsweredAt = performance.now()
      retryAfterMs = 0
      failureStreak = 0
      backoffBypassed = false
      notifyStopped(previous, distros, startedAt)
      notifyConfirmedObservation(distros, startedAt)
      return { distros, confirmed: true }
    })
    .catch((error: unknown) => {
      armRetryAfterFailure()
      console.warn('[wsl] running-distro probe failed; falling back to last-known-good list', error)
      return { distros: cache ?? [], confirmed: false }
    })
    .finally(() => {
      if (inFlightProbe === result) {
        inFlightProbe = null
      }
    })
  inFlightProbe = result
  return result
}

/** Last confirmed running list without probing; null before any probe has succeeded. */
export function peekConfirmedRunningWslDistros(): readonly string[] | null {
  return cache
}

/** The last confirmed list with its probe's start and answer, for callers that must judge its age. */
export function peekConfirmedRunningWslDistrosObservation(): {
  distros: readonly string[]
  probeStartedAt: number
  answeredAt: number
} | null {
  return cache
    ? { distros: cache, probeStartedAt: cacheStartedAt, answeredAt: cacheAnsweredAt }
    : null
}
