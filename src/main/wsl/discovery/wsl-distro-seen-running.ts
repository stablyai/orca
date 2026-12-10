import { confirmedWslRunningFloor, wslStopWindowKey } from './wsl-distro-stop-window'

// When a process inside the distro last reported in (e.g. a WSL watcher snapshot, every ~2 s).
// Only a running distro can produce that output, so it is the same proof a running list gives.
const seenRunningAt = new Map<string, number>()

/** Output just arrived from a process running inside `distro`. A map write: safe per frame. */
export function noteWslDistroSeenRunning(distro: string): void {
  seenRunningAt.set(wslStopWindowKey(distro), performance.now())
}

/**
 * Without probing: in-distro output arrived within `maxAgeMs` and after any stop's confirm window
 * (a link dying in the distro, or a list that saw it stop, voids older output). Bounded like the
 * running-list lease, so it never trusts the distro for longer than a list answer would.
 */
export function wasWslDistroSeenRunningWithin(distro: string, maxAgeMs: number): boolean {
  const seenAt = seenRunningAt.get(wslStopWindowKey(distro))
  return (
    seenAt !== undefined &&
    performance.now() - seenAt <= maxAgeMs &&
    seenAt >= confirmedWslRunningFloor(distro)
  )
}

/** Test seam. */
export function resetWslDistroSeenRunningForTests(): void {
  seenRunningAt.clear()
}
