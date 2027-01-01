import { listRunningWslDistrosAsync } from './distro-catalog'
import { resolveWslDefaultDistro } from './wsl-default-distro'
import { outsideWslUserAct } from './wsl-user-act-scope'
import { onWslDistroLaunchSignal } from './wsl-distro-launch-signal'
import {
  onConfirmedRunningWslDistros,
  onRunningWslDistrosStopped,
  peekConfirmedRunningWslDistros,
  peekConfirmedRunningWslDistrosObservation
} from './wsl-running-distro-cache'
import {
  confirmedWslRunningFloor,
  onWslDistroStopRecorded,
  recordWslDistroMayHaveStopped,
  wslRunningProofFloor,
  recordWslDistroWoken,
  recordWslRunningListObserved,
  settledWslRunningFloor as settledRunningFloor,
  sleepUntilPerformanceTime,
  wslDistroMayHaveStoppedAt,
  wslDistroWakeActStartedAt,
  wslDistroWokenAt,
  WSL_STOP_CONFIRM_MAX_WAIT_MS,
  WSL_STOP_SETTLE_MS
} from './wsl-distro-stop-window'

export {
  WSL_STOP_CONFIRM_MAX_WAIT_MS,
  WSL_STOP_CONFIRM_MS,
  WSL_STOP_SETTLE_MS
} from './wsl-distro-stop-window'
export {
  deferUntilWslDistroRunning,
  hasWslDistroWorkDeferred,
  noteWslDistrosRunning
} from './wsl-distro-deferred-work'

// Background work must not boot stopped distros: old WSL idle-stop can erase VM-wide WSLInterop (microsoft/WSL#13885).

// A burst of callers that name no start time shares one list this recent.
const RUNNING_LIST_SHARE_MS = 1_000

let unsubscribeStops: (() => void) | null = null
let unsubscribeObserved: (() => void) | null = null
let unsubscribeRecordedStops: (() => void) | null = null

function distroKey(distro: string): string {
  return distro.trim().toLowerCase()
}

/** Require a fresh running-list result; last-known-good fallback could boot a distro that has since stopped. */
export async function listConfirmedRunningWslDistros(
  options: { startedAfter?: number } = {}
): Promise<string[]> {
  ensureStopSubscription()
  return listRunningWslDistrosAsync({ requireConfirmed: true, ...options }).catch(() => [])
}

export type WslRunningDistrosRead =
  | { status: 'confirmed'; distros: string[] }
  | { status: 'unavailable' }

/** Preserve probe failure separately from a confirmed stopped distro. `startedAfter`: see resolveRunningWslDistros. */
export async function readConfirmedRunningWslDistros(
  options: { startedAfter?: number; bypassFailureBackoff?: boolean } = {}
): Promise<WslRunningDistrosRead> {
  ensureStopSubscription()
  try {
    return {
      status: 'confirmed',
      distros: await listRunningWslDistrosAsync({ requireConfirmed: true, ...options })
    }
  } catch {
    return { status: 'unavailable' }
  }
}

// `shellExit`: the stop was a guest shell's own reported exit, so only the settle applies.
// `seen`: a confirmed running list omitted the distro, so the stop is proven (not just possible).
// `disappeared`: a confirmed running list no longer names a distro the previous list included.
export type WslDistroGateNote = {
  kind: 'stopped' | 'woken'
  distro: string
  shellExit?: boolean
  seen?: boolean
  disappeared?: boolean
  observedAt?: number
}
const noteListeners = new Set<(note: WslDistroGateNote) => void>()

function ensureStopSubscription(): void {
  unsubscribeObserved ??= onConfirmedRunningWslDistros(recordWslRunningListObserved)
  unsubscribeRecordedStops ??= onWslDistroStopRecorded((distro, observedAt) => {
    notifyGateNoteListeners({ kind: 'stopped', distro, observedAt })
  })
  unsubscribeStops ??= onRunningWslDistrosStopped((stopped, _running, observedAt) => {
    for (const candidate of stopped) {
      recordWslDistroMayHaveStopped(candidate, { seen: true, disappeared: true, observedAt })
      notifyGateNoteListeners({
        kind: 'stopped',
        distro: candidate,
        seen: true,
        disappeared: true,
        observedAt
      })
    }
  })
}

/** Stop and wake notes, for a utility process (the session scanner) whose own gate never hears them. */
export function onWslDistroGateNote(listener: (note: WslDistroGateNote) => void): () => void {
  ensureStopSubscription()
  noteListeners.add(listener)
  return () => noteListeners.delete(listener)
}

// A user act's onSettled notes its wake while the act still holds; listeners are background work.
function notifyGateNoteListeners(note: WslDistroGateNote): void {
  outsideWslUserAct(() => {
    for (const listener of noteListeners) {
      try {
        listener(note)
      } catch {
        // Isolate listener failure so later subscribers still receive the note.
      }
    }
  })
}

/**
 * A link into the distro died, or a read saw it stop: later running reads must start after it
 * settles. `shellExit`: a bridge pane's guest shell reported its own exit first (a terminate or
 * shutdown kills it without that), so a list naming the distro needs no confirm window.
 * `seen`: a confirmed running list read after it omits the distro, which proves the stop.
 */
export function noteWslDistroMayHaveStopped(
  distro: string,
  options: { shellExit?: boolean; seen?: boolean; disappeared?: boolean; observedAt?: number } = {}
): void {
  recordWslDistroMayHaveStopped(distro, options)
  notifyGateNoteListeners({
    kind: 'stopped',
    distro,
    ...(options.shellExit ? { shellExit: true } : {}),
    ...(options.seen ? { seen: true } : {}),
    ...(options.disappeared ? { disappeared: true } : {}),
    ...(options.observedAt !== undefined ? { observedAt: options.observedAt } : {})
  })
}

/**
 * A user act just touched the distro, which starts it: an older 'stopped' read no longer answers.
 * `actStartedAt`, for an act that succeeded: one begun after a stop also proves the distro started.
 */
export function noteWslDistroWoken(distro: string, actStartedAt?: number): void {
  recordWslDistroWoken(distro, actStartedAt)
  notifyGateNoteListeners({ kind: 'woken', distro })
}

/** A wsl.exe launch starts its distro: if the last read said stopped, that read no longer answers. */
export function noteWslDistroLaunched(distro: string): void {
  const running = peekConfirmedRunningWslDistros()
  if (running && !running.some((candidate) => distroKey(candidate) === distroKey(distro))) {
    noteWslDistroWoken(distro)
  }
}
onWslDistroLaunchSignal(noteWslDistroLaunched)

/** Whether a user act or Orca launch woke `distro` at or after `since` (performance.now()). */
export function wasWslDistroWokenSince(distro: string, since: number): boolean {
  return wslDistroWokenAt(distro) >= since
}

/**
 * Whether a succeeded user act that began after the last stop woke `distro`: that act started it.
 * Not any wake: a wake is stamped when an act settles, even a failed act begun before the stop.
 */
export function wasWslDistroStartedByActSinceLastStop(distro: string): boolean {
  return wslDistroWakeActStartedAt(distro) > wslDistroMayHaveStoppedAt(distro)
}

/** Whether a link into `distro` died, or a read saw it stop, at or after `since`. */
export function wasWslDistroMayHaveStoppedSince(distro: string, since: number): boolean {
  return wslDistroMayHaveStoppedAt(distro) >= since
}

/** Whether a succeeded user act begun at or after `since` woke `distro`: it started the distro. */
export function wasWslDistroStartedByActSince(distro: string, since: number): boolean {
  return wslDistroWakeActStartedAt(distro) >= since
}

/**
 * The earliest start a running read may have: after `startedAfter` (a performance.now() time, at
 * most one settle window ahead) and any stop's settle window. Waits until that moment has passed,
 * so a probe started on return qualifies.
 */
export async function settledWslRunningReadAnchor(
  distro: string,
  startedAfter: number | undefined
): Promise<number | undefined> {
  ensureStopSubscription()
  const floor = settledRunningFloor(distro)
  if (startedAfter === undefined && floor === -Infinity) {
    return undefined
  }
  // Further ahead than a settle window is the wrong clock (say, Date.now()) and would never be reached.
  // Unnamed: the floor alone would accept every list since that stop or wake, however old.
  const requested =
    startedAfter === undefined
      ? performance.now() - RUNNING_LIST_SHARE_MS
      : Math.min(startedAfter, performance.now() + WSL_STOP_SETTLE_MS)
  const anchor = Math.max(requested, floor)
  await sleepUntilPerformanceTime(anchor)
  return anchor
}

/**
 * A read from `anchor` named `distro`: if `distro` may still be stopping (WSL_STOP_CONFIRM_MS),
 * waits out that window and returns the start a re-read must have to prove it runs; else undefined.
 * 'capped' when the window ends past `waitUntil`: stops keep coming, so the distro isn't proven up.
 */
export async function confirmWslRunningReadAnchor(
  distro: string,
  anchor: number | undefined,
  waitUntil = Infinity
): Promise<number | undefined | 'capped'> {
  // A wake since the read began voids no running answer; a stop does, even one a list saw end
  // (noted when that list landed): a read begun inside its settle window may predate it.
  const floor = wslRunningProofFloor(distro)
  if (floor <= (anchor ?? -Infinity)) {
    return undefined
  }
  if (floor > waitUntil) {
    return 'capped'
  }
  await sleepUntilPerformanceTime(floor)
  return floor
}

function namesDistro(read: WslRunningDistrosRead, distro: string): boolean {
  return (
    read.status === 'confirmed' &&
    read.distros.some((candidate) => distroKey(candidate) === distroKey(distro))
  )
}

/**
 * The last confirmed list, when it names `distro` and was probed after `startedAfter` and any stop's
 * windows. A user act settling since (an Explorer expand, a file open) leaves it standing: acts
 * start distros, never stop them, so a burst of them must not cost a `wsl.exe` list each.
 */
function runningProofSince(
  distro: string,
  startedAfter: number | undefined
): readonly string[] | null {
  const observation = peekConfirmedRunningWslDistrosObservation()
  if (
    startedAfter === undefined ||
    observation === null ||
    observation.probeStartedAt < Math.max(startedAfter, wslRunningProofFloor(distro)) ||
    !observation.distros.some((candidate) => distroKey(candidate) === distroKey(distro))
  ) {
    return null
  }
  return observation.distros
}

export function hasWslRunningProofSince(distro: string, since: number): boolean {
  return runningProofSince(distro, since) !== null
}

export function hasWslRunningProofWithin(distro: string, maxAgeMs: number): boolean {
  return hasWslRunningProofSince(distro, performance.now() - maxAgeMs)
}

/**
 * One running read for `distro`: a list naming it inside a stop's confirm window is read again past
 * it, and again past a later stop noted while it waited, for at most WSL_STOP_CONFIRM_MAX_WAIT_MS.
 * Past that cap it answers unavailable: background work skips the distro, and nothing calls it stopped.
 */
async function readConfirmingRunning(
  distro: string,
  startedAfter: number | undefined,
  read: (startedAfter: number | undefined) => Promise<WslRunningDistrosRead>
): Promise<WslRunningDistrosRead> {
  const proof = runningProofSince(distro, startedAfter)
  if (proof) {
    return { status: 'confirmed', distros: [...proof] }
  }
  let anchor = await settledWslRunningReadAnchor(distro, startedAfter)
  let running = await read(anchor)
  const waitUntil = performance.now() + WSL_STOP_CONFIRM_MAX_WAIT_MS
  while (namesDistro(running, distro)) {
    const confirmAnchor = await confirmWslRunningReadAnchor(distro, anchor, waitUntil)
    if (confirmAnchor === 'capped') {
      return { status: 'unavailable' }
    }
    if (confirmAnchor === undefined) {
      break
    }
    anchor = confirmAnchor
    running = await read(anchor)
  }
  return running
}

/**
 * Without probing: the last confirmed list names `distro` and was probed after any stop settled.
 * `maxAgeMs` also bounds the list's age, for stops nothing reports (e.g. WSL's own idle stop).
 * `answeredWithinMs` bounds it from the answer, so a slow wsl.exe doesn't age its own list.
 */
export function wasWslDistroLastSeenRunningSettled(
  distro: string,
  options: { maxAgeMs?: number; answeredWithinMs?: number } = {}
): boolean {
  const observation = peekConfirmedRunningWslDistrosObservation()
  return (
    observation !== null &&
    observation.probeStartedAt >= confirmedWslRunningFloor(distro) &&
    (options.maxAgeMs === undefined ||
      performance.now() - observation.probeStartedAt <= options.maxAgeMs) &&
    (options.answeredWithinMs === undefined ||
      performance.now() - observation.answeredAt <= options.answeredWithinMs) &&
    observation.distros.some((candidate) => distroKey(candidate) === distroKey(distro))
  )
}

/** A confirmed list from a probe started after `startedAfter` and after `distro`'s stop settled. */
export async function readSettledConfirmedRunningWslDistros(
  distro: string,
  startedAfter?: number
): Promise<WslRunningDistrosRead> {
  return readConfirmingRunning(distro, startedAfter, (anchor) =>
    readConfirmedRunningWslDistros({ startedAfter: anchor })
  )
}

export type WslDistroRunningState = 'running' | 'stopped' | 'unverifiable'

/** A failed read is 'unverifiable', never a stop; `retryUnverifiable` re-reads once past the failure backoff. */
export async function readWslDistroRunningState(
  distro: string,
  options: { startedAfter?: number; retryUnverifiable?: boolean } = {}
): Promise<WslDistroRunningState> {
  const read = await readConfirmingRunning(distro, options.startedAfter, async (startedAfter) => {
    const first = await readConfirmedRunningWslDistros({ startedAfter })
    return first.status === 'unavailable' && options.retryUnverifiable
      ? readConfirmedRunningWslDistros({ startedAfter, bypassFailureBackoff: true })
      : first
  })
  if (read.status === 'unavailable') {
    return 'unverifiable'
  }
  return namesDistro(read, distro) ? 'running' : 'stopped'
}

/** `startedAfter`: only a running-list read started after it counts, e.g. after a link died. */
export async function isWslDistroRunning(
  distro: string,
  options: { startedAfter?: number } = {}
): Promise<boolean> {
  return (await readWslDistroRunningState(distro, options)) === 'running'
}

/** Missing distro selects the default, matching wsl.exe and the exec gate; an unnamed default fails closed. */
export async function isWslDistroRunningForBackgroundWork(
  distro: string | null | undefined
): Promise<boolean> {
  if (process.platform !== 'win32') {
    return false
  }
  const target = distro?.trim() || (await resolveWslDefaultDistro())
  return typeof target === 'string' && target ? isWslDistroRunning(target) : false
}
