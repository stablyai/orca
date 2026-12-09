/** A distro started outside Orca (a Windows shell's `wsl -d`) reports nothing; the user's return re-reads the running list. */
import {
  hasWslDistroWorkDeferred,
  readConfirmedRunningWslDistros
} from '../discovery/wsl-background-distro-gate'
import { peekConfirmedRunningWslDistrosObservation } from '../discovery/wsl-running-distro-cache'

// App focus and a user's calls share one read per window; a running list never boots a distro.
export const WSL_STOPPED_DISTRO_RECHECK_MS = 5_000

// Work a running answer resumes: liveness's stop of a connected host and a launch connect. A
// renderer's refused read waits on the visible backoff poll instead, never on focus (STA-25141).
const RESUMABLE_DEFERRALS = ['wsl-orcad-liveness:', 'wsl-host-launch:']

/** Whether a running answer would act; a parked label alone (e.g. switched off) is no reason. */
export function awaitsWslDistroStart(): boolean {
  return hasWslDistroWorkDeferred(RESUMABLE_DEFERRALS)
}

/** Whether a running read begun at `startedAt` was served from the cache, which may predate a start. */
export function wasRunningReadCached(startedAt: number): boolean {
  const observation = peekConfirmedRunningWslDistrosObservation()
  return observation === null || observation.probeStartedAt < startedAt
}

/** Resolves true once a fresh read answered; a confirmed one drains the deferrals waiting on it. */
export type WslStoppedDistroRecheck = (due: boolean) => Promise<boolean>

export function createWslStoppedDistroRecheck(
  now: () => number = () => performance.now()
): WslStoppedDistroRecheck {
  let lastReadAt = -Infinity
  let inFlight: Promise<boolean> | null = null
  return (due) => {
    if (!due) {
      return Promise.resolve(false)
    }
    if (inFlight) {
      return inFlight
    }
    const at = now()
    if (at - lastReadAt < WSL_STOPPED_DISTRO_RECHECK_MS) {
      return Promise.resolve(false)
    }
    lastReadAt = at
    // Fresh, since the list cached at the stop keeps answering stopped.
    const read = readConfirmedRunningWslDistros({ startedAfter: performance.now() })
      .then(() => true)
      .finally(() => {
        inFlight = null
      })
    inFlight = read
    return read
  }
}

export const recheckStoppedWslDistros = createWslStoppedDistroRecheck()
