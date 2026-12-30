// Why: work deferred for a stopped distro drains only when some probe sees it running. A distro
// started outside Orca (another app, a console) is seen by no Orca probe, so refused reads would
// keep saying "not running" indefinitely. `wsl --list --running` never boots a distro, so while
// work waits, list again on a slow, backing-off cadence.
export const WSL_DEFERRED_RECHECK_FIRST_MS = 30_000
export const WSL_DEFERRED_RECHECK_MAX_MS = 120_000

type RecheckDeps = {
  /** Drops waiting work nobody wants any more (e.g. its distro was unregistered). */
  prune?: () => Promise<void>
  /** Work the poll still serves; past its lifetime, a once-a-minute focus list or Retry serves it. */
  hasDeferredWork: () => boolean
  /** False while no window is visible: the poll pauses; a return's focus lists at most once a minute. */
  canProbe: () => boolean | Promise<boolean>
  /** Lists running distros; a confirmed list drains the work for those running. */
  probe: () => Promise<unknown>
}

let timer: ReturnType<typeof setTimeout> | null = null
let dueAt = 0
let delayMs = WSL_DEFERRED_RECHECK_FIRST_MS
let ticking = false
let runId = 0
// A distro first refused while a tick was in flight: that tick's list may predate its refusal.
let restartAfterTick = false
// Distros this run of the poll already watches: one list answers every reader of a distro.
const watched = new Set<string>()

async function tick(deps: RecheckDeps): Promise<void> {
  const id = runId
  ticking = true
  try {
    // Hidden: neither prune (a registry read) nor list; back off like a listing tick would.
    const visible = await deps.canProbe()
    if (id !== runId) {
      return
    }
    if (visible) {
      await deps.prune?.().catch(() => {})
      if (id !== runId) {
        return
      }
    }
    if (!deps.hasDeferredWork()) {
      endRun()
      return
    }
    if (visible) {
      await deps.probe().catch(() => {})
      if (id !== runId) {
        return
      }
    }
    delayMs = restartAfterTick
      ? WSL_DEFERRED_RECHECK_FIRST_MS
      : Math.min(delayMs * 2, WSL_DEFERRED_RECHECK_MAX_MS)
  } finally {
    if (id === runId) {
      ticking = false
      restartAfterTick = false
    }
  }
  if (!deps.hasDeferredWork()) {
    // This tick's list drained the last of it: a distro refused later starts a fresh run.
    endRun()
  } else if (timer === null) {
    schedule(deps)
  }
}

function endRun(): void {
  delayMs = WSL_DEFERRED_RECHECK_FIRST_MS
  watched.clear()
}

function schedule(deps: RecheckDeps): void {
  dueAt = Date.now() + delayMs
  timer = setTimeout(() => {
    timer = null
    void tick(deps)
  }, delayMs)
  // A pending recheck must never keep the app (or a test worker) alive.
  timer.unref?.()
}

/**
 * Refused work now waits on `distro`. A distro the poll does not watch yet restarts the backoff,
 * so its first recheck is at most the first interval away (one already due sooner is kept). Another
 * reader of a watched distro, or one re-registered after a prune, keeps the cadence: the same list
 * answers it, and resetting per reader would list every 30 s for as long as refusals keep coming.
 */
export function armWslDeferredRunningRecheck(deps: RecheckDeps, distro: string): void {
  const key = distro.trim().toLowerCase()
  // Watched means a timer or tick is live: a run that runs out of work forgets its distros.
  if (watched.has(key)) {
    return
  }
  watched.add(key)
  delayMs = WSL_DEFERRED_RECHECK_FIRST_MS
  if (ticking) {
    // The tick in flight reschedules when it ends, at the first interval.
    restartAfterTick = true
    return
  }
  if (timer && dueAt <= Date.now() + WSL_DEFERRED_RECHECK_FIRST_MS) {
    return
  }
  if (timer) {
    clearTimeout(timer)
  }
  schedule(deps)
}

/** `distro` ran and its waiting work drained: if it stops and is refused again, check it promptly. */
export function forgetWslDeferredRecheckDistro(distro: string): void {
  watched.delete(distro.trim().toLowerCase())
}

/** Stops the recheck; for shutdown and tests. */
export function disposeWslDeferredRunningRecheck(): void {
  runId += 1
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  ticking = false
  restartAfterTick = false
  endRun()
}
