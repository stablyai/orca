// Why: work deferred for a stopped distro drains only when some probe sees it running. A distro
// started outside Orca (another app, a console) is seen by no Orca probe, so refused reads would
// keep saying "not running" indefinitely. `wsl --list --running` never boots a distro, so while
// work waits, list again on a slow, backing-off cadence.
export const WSL_DEFERRED_RECHECK_FIRST_MS = 30_000
export const WSL_DEFERRED_RECHECK_MAX_MS = 120_000

type RecheckDeps = {
  /** Drops waiting work nobody wants any more (e.g. its distro was unregistered). */
  prune?: () => Promise<void>
  /** Work the poll still serves; work past its lifetime waits for focus or Retry instead. */
  hasDeferredWork: () => boolean
  /** False while no window is visible: the poll pauses and window focus rechecks instead. */
  canProbe: () => boolean
  /** Lists running distros; a confirmed list drains the work for those running. */
  probe: () => Promise<unknown>
}

let timer: ReturnType<typeof setTimeout> | null = null
let dueAt = 0
let delayMs = WSL_DEFERRED_RECHECK_FIRST_MS

async function tick(deps: RecheckDeps): Promise<void> {
  // Hidden: neither prune (a registry read) nor list; back off like a listing tick would.
  const visible = deps.canProbe()
  if (visible) {
    await deps.prune?.().catch(() => {})
  }
  if (!deps.hasDeferredWork()) {
    delayMs = WSL_DEFERRED_RECHECK_FIRST_MS
    return
  }
  if (visible) {
    await deps.probe().catch(() => {})
  }
  delayMs = Math.min(delayMs * 2, WSL_DEFERRED_RECHECK_MAX_MS)
  // A newer arm may have scheduled already; it owns the cadence then.
  if (timer === null && deps.hasDeferredWork()) {
    schedule(deps)
  }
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
 * New refused work (a distro and reader not already waiting): restart the backoff so the next
 * recheck is at most the first interval away. A recheck already due sooner is kept, so refusals
 * arriving faster than it fires can't postpone it.
 */
export function armWslDeferredRunningRecheck(deps: RecheckDeps): void {
  delayMs = WSL_DEFERRED_RECHECK_FIRST_MS
  if (timer && dueAt <= Date.now() + WSL_DEFERRED_RECHECK_FIRST_MS) {
    return
  }
  if (timer) {
    clearTimeout(timer)
  }
  schedule(deps)
}

/** Stops the recheck; for shutdown and tests. */
export function disposeWslDeferredRunningRecheck(): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  delayMs = WSL_DEFERRED_RECHECK_FIRST_MS
}
