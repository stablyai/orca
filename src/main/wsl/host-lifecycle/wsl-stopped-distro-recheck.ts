/** A distro started outside Orca (a Windows shell's `wsl -d`) reports nothing; the user's return re-reads the running list. */
import {
  hasWslDistroWorkDeferred,
  readConfirmedRunningWslDistros
} from '../discovery/wsl-background-distro-gate'
import { peekConfirmedRunningWslDistrosObservation } from '../discovery/wsl-running-distro-cache'

// App focus and a user's calls share one read per window; a running list never boots a distro.
export const WSL_STOPPED_DISTRO_RECHECK_MS = 5_000

// Work a running answer resumes: liveness's stop of a connected host, a launch connect, agent mail.
const RESUMABLE_DEFERRALS = ['wsl-orcad-liveness:', 'wsl-host-launch:', 'agent-mail:']
// A renderer's refused read (explorer, Git status, preflight), live or past its poll lifetime.
const READ_WAIT_DEFERRALS = ['renderer-reask:']
/** Focus lists for read waits at most this often (STA-25141), yet a return still recovers promptly. */
export const WSL_READ_WAIT_FOCUS_RECHECK_MS = 60_000

/** Whether a running answer would act; a parked label alone (e.g. switched off) is no reason. */
export function awaitsWslDistroStart(): boolean {
  return hasWslDistroWorkDeferred(RESUMABLE_DEFERRALS)
}

export type WslFocusRecheckOptions = {
  /** Drops read waits nothing could show (project removed, distro unregistered) before listing. */
  pruneReadWaits?: () => Promise<void>
  now?: () => number
}

/**
 * Window focus: lists at once for a resumable wait, and for a read wait (live or past its poll
 * lifetime) only when nothing listed for a minute and the wait survives a prune.
 */
export function createWslFocusRecheck(
  recheck: WslStoppedDistroRecheck,
  options: WslFocusRecheckOptions = {}
): () => Promise<void> {
  const now = options.now ?? (() => performance.now())
  let lastReadWaitListAt = -Infinity
  return async () => {
    if (awaitsWslDistroStart()) {
      await recheck(true)
      return
    }
    if (!hasWslDistroWorkDeferred(READ_WAIT_DEFERRALS)) {
      return
    }
    const at = now()
    const listedAt = peekConfirmedRunningWslDistrosObservation()?.probeStartedAt ?? -Infinity
    // Its own floor too: a failing list leaves no observation and must not list on every focus.
    if (at - Math.max(listedAt, lastReadWaitListAt) < WSL_READ_WAIT_FOCUS_RECHECK_MS) {
      return
    }
    // An expired wait is outside the poll's prune: unpruned, it would list every minute for good.
    await options.pruneReadWaits?.().catch(() => {})
    // Only a list actually taken spends the minute; a throttled one leaves the next focus free.
    if (hasWslDistroWorkDeferred(READ_WAIT_DEFERRALS) && (await recheck(true))) {
      lastReadWaitListAt = at
    }
  }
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
    // Fresh, since the list cached at the stop keeps answering stopped; a failed list's backoff may
    // last minutes, which the user's own act must not wait out.
    const read = readConfirmedRunningWslDistros({
      startedAfter: performance.now(),
      bypassFailureBackoff: true
    })
      .then(() => true)
      .finally(() => {
        inFlight = null
      })
    inFlight = read
    return read
  }
}

export const recheckStoppedWslDistros = createWslStoppedDistroRecheck()
