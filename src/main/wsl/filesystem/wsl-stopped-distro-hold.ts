import {
  onWslDistroGateNote,
  readConfirmedRunningWslDistros,
  wasWslDistroLastSeenRunningSettled
} from '../discovery/wsl-background-distro-gate'
import { onConfirmedRunningWslDistros } from '../discovery/wsl-running-distro-cache'

/**
 * How long a background gate trusts a "stopped" read. Passive readers (port scan, skill discovery,
 * hooks checks) re-ask on every focus or poll; under the 15 s running lease each lapse cost one
 * `wsl --list --running`. Main hearing the distro start (a woken note, or a settled confirmed list
 * naming it) ends the hold at once, so only a start outside Orca with nothing waiting waits it out.
 */
export const WSL_STOPPED_DISTRO_HOLD_MS = 60_000

// Keyed by lower-cased distro: WSL names are case-insensitive.
const holds = new Map<string, number>()
let holdsEnded = 0
let unsubscribe: (() => void) | null = null

function key(distro: string): string {
  return distro.trim().toLowerCase()
}

/** Whether a background read of `distro` may answer "stopped" without listing again. */
export function isWslDistroStoppedHeld(distro: string): boolean {
  const until = holds.get(key(distro))
  if (until === undefined) {
    return false
  }
  // The cache is written before any list listener runs: work a list drains (the gate's deferral
  // listener may run before this module's) must see the distro running, not the hold.
  if (until > Date.now() && !wasWslDistroLastSeenRunningSettled(distro)) {
    return true
  }
  release([distro])
  return false
}

/** A read just answered "stopped" for `distro`: hold that answer for background readers. */
export function holdWslDistroStopped(distro: string): void {
  holds.set(key(distro), Date.now() + WSL_STOPPED_DISTRO_HOLD_MS)
  unsubscribe ??= subscribe()
}

/** For work that comes round rarely: lists once if an answer is held, which ends it for a distro that runs. */
export async function recheckHeldWslDistros(): Promise<void> {
  const now = Date.now()
  if ([...holds.values()].some((until) => until > now)) {
    await readConfirmedRunningWslDistros({ startedAfter: performance.now() })
  }
}

/** Counts ended holds: a changed count means a "stopped" answer read before may no longer be true. */
export function wslStoppedDistroHoldsEnded(): number {
  return holdsEnded
}

function subscribe(): () => void {
  const stopNotes = onWslDistroGateNote((note) => {
    if (note.kind === 'woken') {
      release([note.distro])
    }
  })
  // A list probed while a distro was still stopping names it too: only a settled one releases.
  const stopRunning = onConfirmedRunningWslDistros((distros) =>
    release(distros.filter((distro) => wasWslDistroLastSeenRunningSettled(distro)))
  )
  return () => {
    stopNotes()
    stopRunning()
  }
}

function release(distros: readonly string[]): void {
  for (const distro of distros) {
    if (holds.delete(key(distro))) {
      holdsEnded += 1
    }
  }
  if (holds.size === 0 && unsubscribe) {
    unsubscribe()
    unsubscribe = null
  }
}

/** For tests: whether the release listeners are subscribed. */
export function hasWslStoppedDistroHoldListeners(): boolean {
  return unsubscribe !== null
}

/** For tests: drop every hold and listener. */
export function resetWslStoppedDistroHoldsForTests(): void {
  holds.clear()
  unsubscribe?.()
  unsubscribe = null
}
