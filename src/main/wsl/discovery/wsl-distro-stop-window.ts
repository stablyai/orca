/**
 * When a link into a distro dies it may be stopping. Right after, a running list that omits the
 * distro already proves it stopped, but one that names it may predate the stop finishing.
 */

// Right after a stop WSL can still list the distro; a running read started inside this window never counts.
// Covers the orcad liveness EXIT_SETTLE_MS (its test enforces that); not imported, to keep this module's graph small.
export const WSL_STOP_SETTLE_MS = 500
// `wsl --terminate` waits for the distro's processes to exit, which takes seconds, and WSL lists
// the distro until it is done (Windows QA: Orca re-booted a distro about 2 s after the user's
// `wsl -t`). Background work treats a list naming the distro as running only from this long after
// the stop; anything sooner may be the stop still in progress, and an exec into it boots it again.
export const WSL_STOP_CONFIRM_MS = 5_000

const mayHaveStoppedAt = new Map<string, number>()
const wokenAt = new Map<string, number>()
const stopSeenAt = new Map<string, number>()

export function wslStopWindowKey(distro: string): string {
  return distro.trim().toLowerCase()
}

/** `seen`: a running list already omits the distro, so its stop is over, not in progress. */
export function recordWslDistroMayHaveStopped(distro: string, seen = false): void {
  const now = performance.now()
  mayHaveStoppedAt.set(wslStopWindowKey(distro), now)
  if (seen) {
    stopSeenAt.set(wslStopWindowKey(distro), now)
  }
}

/** A confirmed list probed after a possible stop that omits the distro: that stop is over. */
export function recordWslRunningListObserved(
  distros: readonly string[],
  probeStartedAt: number
): void {
  const listed = new Set(distros.map(wslStopWindowKey))
  for (const [key, stoppedAt] of mayHaveStoppedAt) {
    if (probeStartedAt >= stoppedAt && !listed.has(key)) {
      stopSeenAt.set(key, stoppedAt)
    }
  }
}

export function recordWslDistroWoken(distro: string): void {
  wokenAt.set(wslStopWindowKey(distro), performance.now())
}

export function wslDistroWokenAt(distro: string): number {
  return wokenAt.get(wslStopWindowKey(distro)) ?? -Infinity
}

/** The earliest start a read may have to count at all: after any stop's settle, or a wake. */
export function settledWslRunningFloor(distro: string): number {
  const stoppedAt = mayHaveStoppedAt.get(wslStopWindowKey(distro))
  return Math.max(
    stoppedAt === undefined ? -Infinity : stoppedAt + WSL_STOP_SETTLE_MS,
    wslDistroWokenAt(distro)
  )
}

/**
 * The earliest start a read naming the distro may have to prove it runs: past the stop's confirm
 * window, unless a user act woke the distro since the stop (then the wake started it) or a list
 * already saw the stop finish (then a list naming it again saw a new start).
 */
export function confirmedWslRunningFloor(distro: string): number {
  const key = wslStopWindowKey(distro)
  const stoppedAt = mayHaveStoppedAt.get(key)
  const woken = wslDistroWokenAt(distro)
  if (stoppedAt === undefined || woken >= stoppedAt || (stopSeenAt.get(key) ?? -1) >= stoppedAt) {
    return settledWslRunningFloor(distro)
  }
  return Math.max(stoppedAt + WSL_STOP_CONFIRM_MS, woken)
}

/** Timers truncate to whole ms on a ms clock and can wake ~2ms short; sleep until `at` has passed. */
export async function sleepUntilPerformanceTime(at: number): Promise<void> {
  while (performance.now() < at) {
    await new Promise((resolve) => setTimeout(resolve, Math.ceil(at - performance.now())))
  }
}
