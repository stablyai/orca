import { confirmedWslRunningFloor, wslStopWindowKey } from './wsl-distro-stop-window'

// When a live process inside the distro last reported in (e.g. a WSL watcher snapshot, every ~2 s).
// Only a running distro can produce that output, so it is the same proof a running list gives.
const seenRunningAt = new Map<string, number>()
// Live reporting processes per distro. While one runs, WSL can't idle-stop the distro.
const liveSources = new Map<string, number>()

export type WslDistroSeenRunningSource = {
  /** Output just arrived from the process. A map write: safe per frame. */
  note: () => void
  /** The process is going away on purpose or has exited. Idempotent. */
  release: () => void
}

/**
 * A process running inside `distro` whose output proves the distro runs. When the last live one
 * is released (say, a watcher disposed with its workspace), its output stops counting at once:
 * no Orca process holds the distro any more, so WSL's own idle stop may follow, unsignalled.
 */
export function trackWslDistroSeenRunning(distro: string): WslDistroSeenRunningSource {
  const key = wslStopWindowKey(distro)
  liveSources.set(key, (liveSources.get(key) ?? 0) + 1)
  let live = true
  return {
    note: () => {
      if (live) {
        seenRunningAt.set(key, performance.now())
      }
    },
    release: () => {
      if (!live) {
        return
      }
      live = false
      const remaining = (liveSources.get(key) ?? 1) - 1
      if (remaining > 0) {
        liveSources.set(key, remaining)
        return
      }
      liveSources.delete(key)
      seenRunningAt.delete(key)
    }
  }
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
  liveSources.clear()
}
