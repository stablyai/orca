/**
 * When a link into a distro dies it may be stopping. Right after, a running list that omits the
 * distro already proves it stopped, but one that names it may predate the stop finishing.
 */

// Right after a stop WSL can still list the distro; a running read started inside this window never counts.
// Covers the orcad liveness EXIT_SETTLE_MS (its test enforces that); not imported, to keep this module's graph small.
export const WSL_STOP_SETTLE_MS = 500
// `wsl --terminate` takes seconds and WSL lists the distro until it is done (QA saw a reboot 2 s
// after `wsl -t`): a list naming it counts as running only from this long after the stop.
export const WSL_STOP_CONFIRM_MS = 5_000
// Each later stop moves the window on; a link crash-looping into the distro must not stall a reader.
export const WSL_STOP_CONFIRM_MAX_WAIT_MS = 15_000

const mayHaveStoppedAt = new Map<string, number>()
// The latest possible stop that may be a real one; a guest shell that said it was exiting is not.
const suspectedStopAt = new Map<string, number>()
const stopSettleAt = new Map<string, number>()
const stopConfirmAt = new Map<string, number>()
const wokenAt = new Map<string, number>()
// When the last user act that woke the distro started; only one begun after a stop proves a start.
const wakeActStartedAt = new Map<string, number>()
const stopSeenAt = new Map<string, number>()
const runningDoubtedAt = new Map<string, number>()
const recordedStopListeners = new Set<(distro: string, observedAt: number) => void>()

export function onWslDistroStopRecorded(
  listener: (distro: string, observedAt: number) => void
): () => void {
  recordedStopListeners.add(listener)
  return () => recordedStopListeners.delete(listener)
}

export function wslStopWindowKey(distro: string): string {
  return distro.trim().toLowerCase()
}

/**
 * `seen`: a running list already omits the distro, so its stop is over, not in progress.
 * `shellExit`: the guest shell reported its own exit just before it, so only the settle applies.
 * `disappeared`: a confirmed running list no longer includes a distro the previous list named.
 */
export function recordWslDistroMayHaveStopped(
  distro: string,
  options: {
    seen?: boolean
    shellExit?: boolean
    disappeared?: boolean
    observedAt?: number
    windowAt?: number
    notify?: boolean
  } = {}
): void {
  const { seen, shellExit, disappeared, observedAt, windowAt, notify } = options
  const key = wslStopWindowKey(distro)
  const now = performance.now()
  const at =
    observedAt !== undefined && Number.isFinite(observedAt) ? Math.min(now, observedAt) : now
  const winAt =
    windowAt !== undefined && Number.isFinite(windowAt) ? Math.max(at, Math.min(now, windowAt)) : at
  mayHaveStoppedAt.set(key, Math.max(mayHaveStoppedAt.get(key) ?? -Infinity, at))
  stopSettleAt.set(key, Math.max(stopSettleAt.get(key) ?? -Infinity, winAt))
  if ((!shellExit && !seen) || disappeared) {
    suspectedStopAt.set(key, Math.max(suspectedStopAt.get(key) ?? -Infinity, at))
    stopConfirmAt.set(key, Math.max(stopConfirmAt.get(key) ?? -Infinity, winAt))
  }
  if (seen) {
    stopSeenAt.set(key, Math.max(stopSeenAt.get(key) ?? -Infinity, winAt))
  }
  if (notify && key) {
    for (const listener of recordedStopListeners) {
      try {
        listener(distro, at)
      } catch {
        // Isolate listener failure so later subscribers still receive the stop.
      }
    }
  }
}

/** No stop, but older "running" answers no longer count: `wsl --terminate` ends a run without a word. */
export function doubtWslDistroRunning(distro: string): void {
  const key = wslStopWindowKey(distro)
  stopSettleAt.set(key, performance.now())
  runningDoubtedAt.set(key, performance.now())
}

/** A list from the confirm window may name a stopping distro: it counts, but not past that window. */
function wslRunningDoubtFloor(distro: string): number {
  const over = (runningDoubtedAt.get(wslStopWindowKey(distro)) ?? -Infinity) + WSL_STOP_CONFIRM_MS
  return over <= performance.now() ? over : -Infinity
}

/** When a link into the distro last died (or a read saw it stop); -Infinity if never. */
export function wslDistroMayHaveStoppedAt(distro: string): number {
  return mayHaveStoppedAt.get(wslStopWindowKey(distro)) ?? -Infinity
}

/** When the latest unasked possible stop (neither a shell exit nor a seen list omission) was noted; -Infinity if never. */
export function wslDistroSuspectedStopAt(distro: string): number {
  return suspectedStopAt.get(wslStopWindowKey(distro)) ?? -Infinity
}

/** When the last stop a list saw end was noted; -Infinity if none. */
export function wslDistroStopSeenAt(distro: string): number {
  return stopSeenAt.get(wslStopWindowKey(distro)) ?? -Infinity
}

/** A confirmed list probed after a possible stop that omits the distro: that stop is over. */
export function recordWslRunningListObserved(
  distros: readonly string[],
  probeStartedAt: number
): void {
  const listed = new Set(distros.map(wslStopWindowKey))
  for (const [key, stoppedAt] of stopSettleAt) {
    if (probeStartedAt >= stoppedAt && !listed.has(key)) {
      stopSeenAt.set(key, Math.max(stopSeenAt.get(key) ?? -Infinity, stoppedAt))
    }
  }
}

/**
 * `actStartedAt`: when the succeeded act that woke it began. Omitted (a launch signal, a failed or
 * forwarded act), the wake still voids older "stopped" reads but proves no start past a stop.
 */
export function recordWslDistroWoken(distro: string, actStartedAt?: number): void {
  const key = wslStopWindowKey(distro)
  wokenAt.set(key, performance.now())
  if (actStartedAt !== undefined) {
    wakeActStartedAt.set(key, Math.max(actStartedAt, wakeActStartedAt.get(key) ?? -Infinity))
  }
}

/** When the latest act that proved a start began; -Infinity if none. */
export function wslDistroWakeActStartedAt(distro: string): number {
  return wakeActStartedAt.get(wslStopWindowKey(distro)) ?? -Infinity
}

export function wslDistroWokenAt(distro: string): number {
  return wokenAt.get(wslStopWindowKey(distro)) ?? -Infinity
}

/** The earliest start a read may have past the latest stop's settle; -Infinity without a stop. */
export function wslStopSettleFloor(distro: string): number {
  const stoppedAt = stopSettleAt.get(wslStopWindowKey(distro))
  return stoppedAt === undefined ? -Infinity : stoppedAt + WSL_STOP_SETTLE_MS
}

/** The earliest start a read may have to count at all: after any stop's settle, or a wake. */
export function settledWslRunningFloor(distro: string): number {
  return Math.max(wslStopSettleFloor(distro), wslDistroWokenAt(distro))
}

/**
 * The earliest start a read naming the distro must have to prove it runs after a possible stop
 * that may be real (not a guest shell's own exit): past that stop's confirm window, unless a user
 * act begun after the stop woke it (then the act started it) or a list already saw the stop finish
 * (then a list naming it again saw a new start). -Infinity without such a stop: a wake alone voids
 * no running read.
 */
export function wslStopConfirmFloor(distro: string): number {
  const key = wslStopWindowKey(distro)
  const stoppedAt = stopConfirmAt.get(key)
  if (
    stoppedAt === undefined ||
    wslDistroWakeActStartedAt(distro) >= stoppedAt ||
    (stopSeenAt.get(key) ?? -Infinity) >= stoppedAt
  ) {
    return -Infinity
  }
  return Math.max(stoppedAt + WSL_STOP_CONFIRM_MS, wslDistroWokenAt(distro))
}

/**
 * The earliest start a list naming the distro must have to prove it runs now: past any stop's
 * settle and confirm windows, even a stop a list saw end. A wake voids only "stopped" answers: a
 * user act never stops a distro.
 */
export function wslRunningProofFloor(distro: string): number {
  return Math.max(
    wslStopSettleFloor(distro),
    wslStopConfirmFloor(distro),
    wslRunningDoubtFloor(distro)
  )
}

/** The earliest start a read naming the distro may have to prove it runs: settled and confirmed. */
export function confirmedWslRunningFloor(distro: string): number {
  return Math.max(settledWslRunningFloor(distro), wslRunningProofFloor(distro))
}

/** Timers truncate to whole ms on a ms clock and can wake ~2ms short; sleep until `at` has passed. */
export async function sleepUntilPerformanceTime(at: number): Promise<void> {
  while (performance.now() < at) {
    await new Promise((resolve) => setTimeout(resolve, Math.ceil(at - performance.now())))
  }
}
